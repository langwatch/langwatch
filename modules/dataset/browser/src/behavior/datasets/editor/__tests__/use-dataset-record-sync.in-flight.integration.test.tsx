/**
 * @vitest-environment jsdom
 * The record sync tells its host which records it has a write on its way for, from the
 * moment it sends until the server answers, so the host does not send them a second time.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingSavedChanges } from "../../../../model/pending-saved-changes.ts";
import { DATASET_SYNC_DEBOUNCE_MS, useDatasetRecordSync } from "../use-dataset-record-sync.ts";

type Handlers = { onSuccess: () => void; onError: (error: { message: string }) => void };
const { writes } = vi.hoisted(() => ({
  writes: [] as { name: string; handlers: Handlers }[],
}));

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    datasetRecord: {
      update: {
        useMutation: () => ({
          mutate: (_input: unknown, handlers: Handlers) =>
            writes.push({ name: "update", handlers }),
        }),
      },
      deleteMany: {
        useMutation: () => ({
          mutate: (_input: unknown, handlers: Handlers) =>
            writes.push({ name: "deleteMany", handlers }),
        }),
      },
    },
  },
}));

const render = (pending: PendingSavedChanges) => {
  const markInFlight = vi.fn();
  renderHook(() =>
    useDatasetRecordSync({
      projectId: "project-1",
      pendingSavedChanges: pending,
      resolveFullRecord: (_dataset, id) => ({ id, input: "x" }),
      resolveColumns: () => ["input"],
      clearPendingChange: vi.fn(),
      markInFlight,
      onStatus: vi.fn(),
    }),
  );
  act(() => void vi.advanceTimersByTime(DATASET_SYNC_DEBOUNCE_MS));
  return markInFlight;
};

describe("the record sync's in-flight marks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    writes.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("marks an update from its send until it succeeds", () => {
    const mark = render({ "ds-1": { r1: { input: "edited" } } });
    expect(mark.mock.calls).toEqual([["ds-1", ["r1"], true]]);
    act(() => writes[0]!.handlers.onSuccess());
    expect(mark.mock.calls.at(-1)).toEqual(["ds-1", ["r1"], false]);
  });

  it("marks a deletion from its send until it is refused", () => {
    const mark = render({ "ds-1": { r2: { _delete: true } } });
    expect(mark.mock.calls).toEqual([["ds-1", ["r2"], true]]);
    act(() => writes[0]!.handlers.onError({ message: "refused" }));
    expect(mark.mock.calls.at(-1)).toEqual(["ds-1", ["r2"], false]);
  });
});
