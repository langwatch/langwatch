/**
 * Saved-dataset edits and row deletions still waiting out the dataset sync debounce when
 * another experiment is opened: they are sent, once, to their own dataset, before the
 * editor is cleared for the next experiment.
 * @see specs/experiments-v3/experiment-replicate.feature
 * @vitest-environment jsdom
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useWorkbenchAccessRefusal } from "../use-workbench-access.ts";

const AUTOSAVE_DEBOUNCE_MS = 1500;

type Row = {
  id: string;
  slug: string;
  version: number;
  workbenchState: Record<string, unknown> | null;
};

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  fetch: vi.fn(),
  rows: new Map<string, unknown>(),
  route: { slug: "" },
  toast: vi.fn(),
  transport: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("../../experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({
      experiments: {
        getEvaluationsV3BySlug: { invalidate: vi.fn(), reset: vi.fn(), fetch: mocks.fetch },
      },
    }),
    experiments: {
      saveEvaluationsV3: {
        useMutation: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
      },
      getEvaluationsV3BySlug: {
        useQuery: (
          input: { experimentSlug: string },
          options: { enabled?: boolean } | undefined,
        ) => ({
          data:
            options?.enabled === false ? undefined : (mocks.rows.get(input.experimentSlug) ?? null),
          isLoading: false,
        }),
      },
    },
  },
}));

// The dataset client, stubbed at its transport: what the real mutations would send.
vi.mock("@langwatch/dataset-client", () => {
  const mutation = (name: string) => ({
    useMutation: () => ({
      mutate: (
        input: unknown,
        handlers?: { onSuccess?: () => void; onError?: (error: Error) => void },
      ) =>
        void mocks.transport(name, input).then(
          () => handlers?.onSuccess?.(),
          (error: Error) => handlers?.onError?.(error),
        ),
      mutateAsync: (input: unknown) => mocks.transport(name, input),
    }),
  });
  return {
    datasetClient: {
      datasetRecord: { update: mutation("update"), deleteMany: mutation("deleteMany") },
    },
  };
});

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { slug: mocks.route.slug }, push: vi.fn(), replace: mocks.replace }),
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

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const Harness = () => {
  useAutosaveEvaluationsV3();
  // What the workbench table hands dataset's lent record sync.
  useDatasetSyncProps();
  return <div />;
};
// A fresh element each time: rerendering an identical element would bail out.
const tree = () => (
  <QueryClientProvider client={queryClient}>
    <Harness />
  </QueryClientProvider>
);

const dataset = (rows: number) => ({
  id: "ds-1",
  name: "Inline",
  type: "inline",
  columns: [{ id: "input", name: "input", type: "string" }],
  inline: {
    columns: [{ id: "input", name: "input", type: "string" }],
    records: { input: Array(rows).fill("x") },
  },
});
const baseState = (over: Record<string, unknown> = {}) => ({
  name: "Original",
  datasets: [dataset(2)],
  activeDatasetId: "ds-1",
  evaluators: [],
  targets: [],
  ...over,
});
/** A row the way the server returns it. A pre-fix copy still embeds the source's identity. */
const row = (id: string, slug: string, state: Record<string, unknown>, version = 1): Row => ({
  id,
  slug,
  version,
  workbenchState: state,
});

const settle = () => act(async () => void vi.advanceTimersByTime(50));
const wait = () => act(async () => void vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS + 100));
const open = async (slug: string) => {
  mocks.route.slug = slug;
  const view = renderWithDesignSystem(tree());
  await settle();
  return view;
};

const store = () => useEvaluationsV3Store.getState();
const goTo = async (view: { rerender: (ui: React.ReactElement) => void }, slug: string) => {
  mocks.route.slug = slug;
  view.rerender(tree());
  await settle();
};
const savedDataset = {
  id: "ds-saved",
  name: "Saved",
  type: "saved",
  datasetId: "db-1",
  columns: [{ id: "input", name: "input", type: "string" }],
  savedRecords: [
    { id: "r1", input: "edited" },
    { id: "r2", input: "kept" },
  ],
};
/** Opens A on a saved dataset with the given edits queued, as just made. */
const openAWithQueued = async (pending: Record<string, Record<string, unknown>>) => {
  mocks.rows.set("a-slug", row("a-id", "a-slug", baseState({ name: "A" }), 3));
  mocks.rows.set("b-slug", row("b-id", "b-slug", baseState({ name: "B" }), 7));
  const view = await open("a-slug");
  act(() =>
    useEvaluationsV3Store.setState({
      datasets: [savedDataset] as never,
      activeDatasetId: "ds-saved",
      pendingSavedChanges: { "db-1": pending } as never,
    }),
  );
  await act(async () => void vi.advanceTimersByTime(200));
  return view;
};

describe("leaving an experiment with saved-dataset changes still queued", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    queryClient.clear();
    mocks.rows.clear();
    mocks.mutateAsync.mockImplementation(async ({ experimentId }) => ({
      id: experimentId,
      slug: "a-slug",
      version: 4,
      name: "A",
    }));
    mocks.transport.mockResolvedValue({});
    store().reset();
    useWorkbenchAccessRefusal.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @scenario "Dataset changes queued when another experiment is opened are still saved" */
  it("sends a cell edit once, with the full record, to its own dataset", async () => {
    const view = await openAWithQueued({ r1: { input: "edited" } });
    await goTo(view, "b-slug");
    await wait();

    expect(store().experimentId).toBe("b-id");
    expect(mocks.transport).toHaveBeenCalledTimes(1);
    expect(mocks.transport).toHaveBeenCalledWith("update", {
      projectId: "project-1",
      datasetId: "db-1",
      recordId: "r1",
      updatedRecord: { input: "edited" },
      columns: ["input"],
    });
    expect(store().pendingSavedChanges).toEqual({});
  });

  /** @scenario "Dataset changes queued when another experiment is opened are still saved" */
  it("sends a row deletion once, to its own dataset", async () => {
    const view = await openAWithQueued({ r2: { _delete: true } });
    await goTo(view, "b-slug");
    await wait();

    expect(mocks.transport).toHaveBeenCalledTimes(1);
    expect(mocks.transport).toHaveBeenCalledWith("deleteMany", {
      projectId: "project-1",
      datasetId: "db-1",
      recordIds: ["r2"],
    });
  });

  /** @scenario "Dataset changes queued when another experiment is opened are still saved" */
  it("sends nothing when nothing is queued", async () => {
    const view = await openAWithQueued({});
    await goTo(view, "b-slug");
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  /** @scenario "A view-only reader sends no dataset changes when another experiment is opened" */
  it("sends nothing for a reader who cannot save", async () => {
    const view = await openAWithQueued({ r1: { input: "edited" }, r2: { _delete: true } });
    useWorkbenchAccessRefusal.getState().markRefused({
      visit: useWorkbenchAccessRefusal.getState().visit,
    });
    await goTo(view, "b-slug");
    await wait();
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  /** @scenario "A dataset change that cannot be sent when another experiment is opened is told" */
  it("tells the user when a write fails", async () => {
    mocks.transport.mockRejectedValue(new Error("server said no"));
    const view = await openAWithQueued({ r2: { _delete: true } });
    await goTo(view, "b-slug");
    await settle();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  /** @scenario "A row edited again while its earlier write is on its way is sent with the newer value" */
  it("sends the newer value of a row edited again while its earlier write is in flight", async () => {
    mocks.transport.mockReturnValueOnce(new Promise(() => undefined));
    const view = await openAWithQueued({ r1: { input: "edited" } });
    // The regular sync's write of the earlier value is on its way, not yet answered.
    void mocks.transport("update", { recordId: "r1", updatedRecord: { input: "edited" } });
    act(() =>
      useEvaluationsV3Store.setState({
        datasets: [{ ...savedDataset, savedRecords: [{ id: "r1", input: "newer" }] }] as never,
        pendingSavedChanges: { "db-1": { r1: { input: "newer" } } } as never,
      }),
    );

    await goTo(view, "b-slug");
    await wait();

    expect(mocks.transport).toHaveBeenLastCalledWith(
      "update",
      expect.objectContaining({ recordId: "r1", updatedRecord: { input: "newer" } }),
    );
  });
});
