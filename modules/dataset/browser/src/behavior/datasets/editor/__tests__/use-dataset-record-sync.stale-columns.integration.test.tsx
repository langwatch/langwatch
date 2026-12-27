/**
 * @vitest-environment jsdom
 * A cell edit sent before a column rename lands is refused as stale by the server; the
 * rename re-keyed the queued edit, which then syncs again under the new column name. A refusal
 * after a reorder sends the same record once more under the new column order.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingSavedChanges } from "../../../../model/pending-saved-changes.ts";
import { DATASET_SYNC_DEBOUNCE_MS, useDatasetRecordSync } from "../use-dataset-record-sync.ts";

type Handlers = { onSuccess: () => void; onError: (error: Error) => void };
const { updates } = vi.hoisted(() => ({
  updates: [] as { input: Record<string, unknown>; handlers: Handlers }[],
}));

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    datasetRecord: {
      update: {
        useMutation: () => ({
          mutateAsync: (input: Record<string, unknown>) =>
            new Promise<void>((resolve, reject) => {
              updates.push({ input, handlers: { onSuccess: resolve, onError: reject } });
            }),
        }),
      },
      deleteMany: { useMutation: () => ({ mutate: () => undefined }) },
    },
  },
}));

const records: Record<string, Record<string, string>> = {
  before: { id: "rec-1", input: "question one", test: "edited" },
  after: { id: "rec-1", input: "question one", test2: "edited" },
};

function renderSync(pending: PendingSavedChanges = { "ds-1": { "rec-1": { test: "edited" } } }) {
  const onStatus = vi.fn();
  const clearPendingChange = vi.fn();
  const hook = renderHook(
    ({
      pending,
      record,
      columns,
    }: {
      pending: PendingSavedChanges;
      record: Record<string, string>;
      columns: string[] | undefined;
    }) =>
      useDatasetRecordSync({
        projectId: "project-1",
        pendingSavedChanges: pending,
        resolveFullRecord: (_, recordId) => ({ ...record, id: recordId }),
        resolveColumns: () => columns ?? Object.keys(record).filter((key) => key !== "id"),
        clearPendingChange,
        onStatus,
      }),
    {
      initialProps: {
        pending,
        record: records.before!,
        columns: undefined as string[] | undefined,
      },
    },
  );
  return { ...hook, onStatus, clearPendingChange };
}

beforeEach(() => {
  vi.useFakeTimers();
  updates.length = 0;
});

afterEach(() => vi.useRealTimers());

describe("given a cell edit synced under a column a rename then removed", () => {
  describe("when the server refuses it as stale after the rename re-keyed the edit", () => {
    /** @scenario "A pending saved-dataset cell edit follows a column rename" */
    it("reports no error and syncs the edit again under the new column", async () => {
      const { rerender, onStatus } = renderSync();
      act(() => {
        vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS);
      });
      expect(updates[0]?.input).toMatchObject({ columns: ["input", "test"] });

      rerender({
        pending: { "ds-1": { "rec-1": { test2: "edited" } } },
        record: records.after!,
        columns: undefined,
      });
      await act(async () => {
        updates[0]?.handlers.onError(new Error("dataset_stale_columns"));
      });
      act(() => {
        vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS);
      });

      expect(onStatus).not.toHaveBeenCalledWith("error", expect.anything());
      expect(updates[1]?.input).toMatchObject({
        updatedRecord: { input: "question one", test2: "edited" },
        columns: ["input", "test2"],
      });
    });
  });

  describe("when the server refuses it as stale after a reorder of the same columns", () => {
    /** @scenario "A record write that arrives during a column edit waits for it and is refused when keyed by a removed column" */
    it("sends the same record once more under the new order and reports no error", async () => {
      const pending = { "ds-1": { "rec-1": { test: "edited" } } } as PendingSavedChanges;
      const { rerender, onStatus, clearPendingChange } = renderSync(pending);
      act(() => {
        vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS);
      });

      rerender({ pending, record: records.before!, columns: ["test", "input"] });
      await act(async () => {
        updates[0]?.handlers.onError(new Error("dataset_stale_columns"));
      });
      expect(updates[1]?.input).toMatchObject({ columns: ["test", "input"] });
      expect(onStatus, "the retry is still saving").not.toHaveBeenCalledWith("saved");
      await act(async () => {
        updates[1]?.handlers.onSuccess();
      });

      expect(onStatus).not.toHaveBeenCalledWith("error", expect.anything());
      expect(clearPendingChange).toHaveBeenCalledWith("ds-1", "rec-1");
    });
  });

  describe("when the server refuses it as stale and nothing re-keyed the edit", () => {
    /** @scenario "A pending saved-dataset cell edit follows a column rename" */
    it("reports the refusal", async () => {
      const { onStatus } = renderSync();
      act(() => {
        vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS);
      });

      await act(async () => {
        updates[0]?.handlers.onError(new Error("dataset_stale_columns"));
      });

      expect(onStatus).toHaveBeenCalledWith("error", "dataset_stale_columns");
    });
  });
});

describe("given a workbench row with a save in flight", () => {
  const edited = {
    pending: { "ds-1": { "rec-1": { test: "edited", input: "revised" } } },
    record: { id: "rec-1", input: "revised", test: "edited" },
    columns: void 0,
  };

  const drain = () =>
    act(() => {
      vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS);
    });

  /** @scenario "A slow save cannot overwrite a later edit of the same row" */
  it("stores both edits in order and reports saved only after the last write", async () => {
    const { rerender, clearPendingChange, onStatus } = renderSync();
    drain();
    expect(updates[0]?.input.updatedRecord).toEqual({ input: "question one", test: "edited" });

    rerender(edited);
    drain();
    expect(updates).toHaveLength(1);

    await act(async () => updates[0]?.handlers.onSuccess());
    expect(clearPendingChange).not.toHaveBeenCalled();
    expect(onStatus).not.toHaveBeenCalledWith("saved");
    expect(updates[1]?.input.updatedRecord).toEqual({ input: "revised", test: "edited" });

    await act(async () => updates[1]?.handlers.onSuccess());
    expect(clearPendingChange).toHaveBeenCalledExactlyOnceWith("ds-1", "rec-1");
    expect(onStatus).toHaveBeenLastCalledWith("saved");
  });

  /** @scenario "An edit stays pending when a save finishes before the next debounce" */
  it("keeps an edit made just before the earlier save finishes", async () => {
    const { rerender, clearPendingChange } = renderSync();
    drain();
    rerender(edited);
    await act(async () => updates[0]?.handlers.onSuccess());
    expect(clearPendingChange).not.toHaveBeenCalled();

    drain();
    expect(updates[1]?.input.updatedRecord).toEqual({ input: "revised", test: "edited" });
  });

  /** @scenario "Saving one row does not block another row" */
  it("settles independent rows in either order", async () => {
    const { clearPendingChange, onStatus } = renderSync({
      "ds-1": { "rec-1": { test: "edited" }, "rec-2": { test: "edited" } },
    });
    drain();
    expect(updates.map(({ input }) => input.recordId)).toEqual(["rec-1", "rec-2"]);

    await act(async () => updates[1]?.handlers.onSuccess());
    expect(clearPendingChange).toHaveBeenCalledExactlyOnceWith("ds-1", "rec-2");
    expect(onStatus).not.toHaveBeenCalledWith("saved");

    await act(async () => updates[0]?.handlers.onSuccess());
    expect(clearPendingChange).toHaveBeenLastCalledWith("ds-1", "rec-1");
    expect(onStatus).toHaveBeenLastCalledWith("saved");
  });
});
