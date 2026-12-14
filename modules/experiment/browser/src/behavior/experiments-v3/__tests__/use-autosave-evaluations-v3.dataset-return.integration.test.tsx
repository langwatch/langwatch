/**
 * Coming back to an experiment (or opening one that shares its dataset) after dataset edits:
 * the rows shown are what the server holds, through a real query cache and a server that
 * keeps state, and an edit of another cell of the row sends a record holding both edits.
 * @see specs/experiments-v3/experiment-replicate.feature
 * @vitest-environment jsdom
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useSavedDatasetRecords } from "../use-saved-dataset-loader.ts";
import { useWorkbenchAccessRefusal } from "../use-workbench-access.ts";

type Entry = { input: string; other: string };
const mocks = vi.hoisted(() => ({
  /** The server: experiments by slug, and the saved dataset's records. */
  experiments: new Map<string, Record<string, unknown>>(),
  records: [] as { id: string; entry: Record<string, string> }[],
  failWrites: false,
  /** Holds every dataset write until it settles. */
  gate: null as Promise<void> | null,
  toast: vi.fn(),
  route: { slug: "" },
}));

vi.mock("../../experiment-api.ts", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  return {
    experimentApi: {
      useUtils: () => ({
        experiments: { getEvaluationsV3BySlug: { reset: vi.fn(), fetch: vi.fn() } },
      }),
      experiments: {
        saveEvaluationsV3: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: { experimentId: string }) => {
              const row = [...mocks.experiments.values()].find((r) => r.id === input.experimentId)!;
              row.version = (row.version as number) + 1;
              return { id: row.id, slug: row.slug, version: row.version };
            },
          }),
        },
        getEvaluationsV3BySlug: {
          useQuery: (input: { experimentSlug: string }, options: { enabled?: boolean }) =>
            useQuery({
              queryKey: [["experiments", "getEvaluationsV3BySlug"], { input }],
              queryFn: async () => structuredClone(mocks.experiments.get(input.experimentSlug)),
              enabled: options?.enabled !== false,
            }),
        },
      },
    },
  };
});

vi.mock("@langwatch/dataset-client", async () => {
  const { useQuery, useQueryClient } = await import("@tanstack/react-query");
  const write = async (name: string, input: Record<string, unknown>) => {
    await mocks.gate;
    if (mocks.failWrites) throw new Error("write refused");
    if (name === "update") {
      const record = mocks.records.find((r) => r.id === input.recordId)!;
      record.entry = { ...(input.updatedRecord as Record<string, string>) };
    } else {
      const gone = input.recordIds as string[];
      mocks.records = mocks.records.filter((r) => !gone.includes(r.id));
    }
    return {};
  };
  const mutation = (name: string) => ({
    useMutation: () => ({
      mutate: (
        input: Record<string, unknown>,
        handlers?: { onSuccess?: () => void; onError?: (e: Error) => void },
      ) =>
        void write(name, input).then(
          () => handlers?.onSuccess?.(),
          (e) => handlers?.onError?.(e),
        ),
      mutateAsync: (input: Record<string, unknown>) => write(name, input),
    }),
  });
  return {
    datasetClient: {
      useUtils: () => {
        const client = useQueryClient();
        return {
          datasetRecord: {
            getAll: {
              invalidate: ({ datasetId }: { datasetId: string }) =>
                client.invalidateQueries({ queryKey: ["datasetRecord.getAll", datasetId] }),
            },
          },
        };
      },
      datasetRecord: {
        getAll: {
          useQuery: (input: { datasetId: string }, options: { enabled?: boolean }) =>
            useQuery({
              queryKey: ["datasetRecord.getAll", input.datasetId],
              queryFn: async () => ({
                columnTypes: [{ name: "input" }, { name: "other" }],
                datasetRecords: structuredClone(mocks.records),
                truncated: false,
                loadedRows: mocks.records.length,
                totalRows: mocks.records.length,
              }),
              enabled: options?.enabled !== false,
            }),
        },
        update: mutation("update"),
        deleteMany: mutation("deleteMany"),
      },
    },
  };
});

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { slug: mocks.route.slug }, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1", slug: "project" } }),
}));
vi.mock("@langwatch/browser-host/toaster", () => ({ toaster: { create: mocks.toast } }));
vi.mock("../../../model/posthog-error-capture.ts", () => ({
  captureException: vi.fn(),
  toError: vi.fn((e) => (e instanceof Error ? e : new Error(String(e)))),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { useAutosaveEvaluationsV3 } from "../use-autosave-evaluations-v3.ts";
import { useDatasetSyncProps } from "../use-dataset-sync.ts";

let queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let syncProps: ReturnType<typeof useDatasetSyncProps> | undefined;
const Harness = () => {
  useAutosaveEvaluationsV3();
  syncProps = useDatasetSyncProps();
  const saved = useEvaluationsV3Store((state) => state.datasets.find((d) => d.type === "saved"));
  useSavedDatasetRecords(saved);
  return <div />;
};
// A fresh element each time: rerendering an identical element would bail out.
const tree = () => (
  <QueryClientProvider client={queryClient}>
    <Harness />
  </QueryClientProvider>
);

const savedDataset = {
  id: "saved_ds1",
  name: "Saved",
  type: "saved",
  datasetId: "ds1",
  columns: [
    { id: "input_0", name: "input", type: "string" },
    { id: "other_1", name: "other", type: "string" },
  ],
};
const seedExperiment = (id: string) =>
  mocks.experiments.set(`${id}-slug`, {
    id,
    slug: `${id}-slug`,
    version: 3,
    workbenchState: {
      name: id.toUpperCase(),
      datasets: [savedDataset],
      activeDatasetId: "saved_ds1",
      evaluators: [],
      targets: [],
    },
  });

const settle = () => act(async () => void vi.advanceTimersByTime(50));
const settleWell = async () => {
  for (let i = 0; i < 5; i++) await settle();
};
const store = () => useEvaluationsV3Store.getState();
const goTo = async (view: { rerender: (ui: React.ReactElement) => void }, slug: string) => {
  mocks.route.slug = slug;
  view.rerender(tree());
  await settleWell();
};
const shown = (id: string): Entry | undefined => {
  const dataset = store().datasets.find((d) => d.type === "saved");
  const record = dataset?.savedRecords?.find((r) => r.id === id);
  return record ? ({ input: record.input, other: record.other } as Entry) : undefined;
};
const openA = async () => {
  seedExperiment("a");
  seedExperiment("b");
  mocks.records = [
    { id: "r1", entry: { input: "old", other: "o" } },
    { id: "r2", entry: { input: "two", other: "t" } },
  ];
  mocks.route.slug = "a-slug";
  const view = renderWithDesignSystem(tree());
  await settleWell();
  expect(shown("r1")).toEqual({ input: "old", other: "o" });
  return view;
};
const editCell = (columnId: string, value: string) =>
  act(() => store().setCellValue({ datasetId: "saved_ds1", row: 0, columnId, value }));

describe("returning to an experiment after dataset edits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.experiments.clear();
    mocks.failWrites = false;
    mocks.gate = null;
    store().reset();
    useWorkbenchAccessRefusal.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @scenario "Coming back to an experiment shows the dataset rows as last saved" */
  it("shows a quick edit when coming back, and another cell's edit keeps both", async () => {
    const view = await openA();
    editCell("input_0", "new");
    await act(async () => void vi.advanceTimersByTime(200));

    await goTo(view, "b-slug");
    // Another experiment on the same dataset does not show the old copy either.
    expect(shown("r1")?.input).toBe("new");
    await goTo(view, "a-slug");
    expect(shown("r1")?.input).toBe("new");

    editCell("other_1", "o2");
    expect(syncProps!.resolveFullRecord("ds1", "r1")).toEqual({
      id: "r1",
      input: "new",
      other: "o2",
    });
  });

  /** @scenario "Coming back to an experiment shows the dataset rows as last saved" */
  it("shows an edit the regular sync had already saved", async () => {
    const view = await openA();
    editCell("input_0", "new");
    // The regular sync's write landed and cleared its queue.
    mocks.records[0]!.entry = { input: "new", other: "o" };
    act(() => store().clearPendingChange("ds1", "r1"));

    await goTo(view, "b-slug");
    await goTo(view, "a-slug");

    expect(shown("r1")?.input).toBe("new");
    editCell("other_1", "o2");
    expect(syncProps!.resolveFullRecord("ds1", "r1")).toEqual({
      id: "r1",
      input: "new",
      other: "o2",
    });
  });

  /** @scenario "Coming back to an experiment shows the dataset rows as last saved" */
  it("does not show a deleted row again", async () => {
    const view = await openA();
    act(() =>
      useEvaluationsV3Store.setState({
        datasets: store().datasets.map((d) =>
          d.type === "saved"
            ? { ...d, savedRecords: d.savedRecords?.filter((r) => r.id !== "r2") }
            : d,
        ),
        pendingSavedChanges: { ds1: { r2: { _delete: true } } } as never,
      }),
    );
    await act(async () => void vi.advanceTimersByTime(200));

    await goTo(view, "b-slug");
    await goTo(view, "a-slug");

    expect(shown("r2")).toBeUndefined();
    expect(shown("r1")).toBeDefined();
  });

  /** @scenario "A dataset write that fails on leaving is told and the server's rows are shown" */
  it("tells a failed write and shows the server's rows", async () => {
    const view = await openA();
    editCell("input_0", "new");
    await act(async () => void vi.advanceTimersByTime(200));
    mocks.failWrites = true;
    // Someone else's write, which the rows shown must then carry.
    mocks.records[0]!.entry = { input: "theirs", other: "o" };

    await goTo(view, "b-slug");
    await goTo(view, "a-slug");

    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    expect(shown("r1")?.input).toBe("theirs");
  });

  /** @scenario "Coming back to an experiment shows the dataset rows as last saved" */
  it("shows no rows from before a write on its way, then the saved rows", async () => {
    const view = await openA();
    editCell("input_0", "new");
    await act(async () => void vi.advanceTimersByTime(200));
    let land: () => void = () => undefined;
    mocks.gate = new Promise<void>((resolve) => (land = resolve));

    await goTo(view, "b-slug");
    await goTo(view, "a-slug");
    expect(shown("r1")).toBeUndefined();

    land();
    await settleWell();
    expect(shown("r1")?.input).toBe("new");
  });
});
