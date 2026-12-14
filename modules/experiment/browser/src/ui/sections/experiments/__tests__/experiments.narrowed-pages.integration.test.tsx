import { defineSlice } from "@langwatch/browser-host/global-store";
/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { startUiQueryHints } from "@langwatch/browser/query-hints";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { WORKFLOW_HOST_SLICE, type WorkflowHostSlice } from "@langwatch/workflow-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; name: string };
type ListInput = { pageOffset?: number; pageSize?: number };

const db = vi.hoisted(() => ({
  rows: [] as { id: string; name: string }[],
  /** The offsets of every list read, in the order they started. */
  offsets: [] as number[],
  inFlight: 0,
  widest: 0,
  /** Holds the read of one offset on the wire until released. */
  holdOffset: undefined as { offset: number; until: Promise<void> } | undefined,
  /** Offsets whose next read fails once. */
  failOnce: new Set<number>(),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: {}, pathname: "", isReady: true, push: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "proj" } }),
}));

async function readPage(input: ListInput) {
  const offset = input.pageOffset ?? 0;
  db.offsets.push(offset);
  db.inFlight += 1;
  db.widest = Math.max(db.widest, db.inFlight);
  try {
    if (db.holdOffset?.offset === offset) await db.holdOffset.until;
    await Promise.resolve();
    if (db.failOnce.delete(offset)) throw new Error("the page could not be read");
  } finally {
    db.inFlight -= 1;
  }
  const size = input.pageSize ?? 25;
  return {
    experiments: db.rows.slice(offset, offset + size).map((row) => ({
      ...row,
      slug: row.id,
      type: "BATCH_EVALUATION_V2",
      createdAt: new Date().toISOString(),
      archivedAt: null,
      projectId: "project_1",
      updatedAt: Date.now(),
      workflowId: null,
      workbenchState: null,
      runsSummary: { count: 0, latestRun: { timestamps: { createdAt: 0, updatedAt: 0 } } },
    })),
    totalHits: db.rows.length,
  };
}

const doubles = vi.hoisted(() => ({
  idle: { data: undefined, isLoading: false, isFetching: false, isError: false },
  never: () => ({ mutate: () => void 0, mutateAsync: () => void 0, isPending: false }),
  readPage: (async () => undefined) as (input: ListInput) => Promise<unknown>,
  /** What the page handed the delete mutation. */
  deleted: undefined as
    | undefined
    | { onSuccess: (data: unknown, input: { experimentId: string }) => void },
}));
doubles.readPage = (input) => readPage(input);

/** The API is doubled at its boundary: a procedure the page was not meant to call throws. */
vi.mock("../../../../behavior/experiment-api.ts", async () => {
  const { createApiFixture } = await import("@langwatch/test-harness/api-fixture");
  const react = await import("@tanstack/react-query");
  const { trpcQueryKey } = await import("@langwatch/api/web");
  const { idle, never } = doubles;
  const readPage = (input: ListInput) => doubles.readPage(input);
  return {
    experimentApi: createApiFixture(
      {
        useUtils: () =>
          createApiFixture({
            experiments: createApiFixture({
              getAllForEvaluationsList: createApiFixture({
                invalidate: () => void 0,
                setQueriesData: () => void 0,
                fetch: (input: ListInput) => readPage(input),
              }),
              getExperimentBatchEvaluationRuns: createApiFixture({
                invalidate: () => void 0,
                fetch: () => Promise.resolve(),
              }),
            }),
          }),
        experiments: createApiFixture({
          getAllForEvaluationsList: createApiFixture({
            useQuery: (input: ListInput, options: Record<string, unknown>) =>
              react.useQuery({
                ...options,
                queryKey: trpcQueryKey("experiments.getAllForEvaluationsList", {
                  input,
                  type: "query",
                }),
                queryFn: () => readPage(input),
              }),
          }),
          getExperimentBatchEvaluationRuns: createApiFixture({
            useQuery: () => ({ ...idle, refetch: () => void 0 }),
          }),
          getExperimentBatchEvaluationRun: createApiFixture({
            useQuery: () => ({ ...idle, refetch: () => void 0 }),
          }),
          getEvaluationsV3BySlug: createApiFixture({ useQuery: () => ({ data: undefined }) }),
          deleteExperiment: createApiFixture({
            useMutation: (options: NonNullable<typeof doubles.deleted>) => {
              doubles.deleted = options;
              return never();
            },
          }),
          copy: createApiFixture({ useMutation: never }),
          saveEvaluationsV3: createApiFixture({ useMutation: never }),
        }),
      },
      "experiment API",
    ),
  };
});

import ExperimentsPage from "../experiments.screen.tsx";

function publishWorkflowHost() {
  const nothing = () => void 0;
  defineSlice<WorkflowHostSlice>({
    name: WORKFLOW_HOST_SLICE,
    create: () => ({
      scope: () => ({ projectId: "project_1", projectSlug: "proj" }),
      hasPermission: () => true,
      copyTargets: () => [],
      route: () => ({ params: {}, query: {} }),
      setQuery: nothing,
      navigate: nothing,
      back: nothing,
      succeeded: nothing,
      warned: nothing,
      informed: nothing,
      failed: nothing,
    }),
  });
}

beforeEach(() => {
  db.offsets = [];
  db.inFlight = 0;
  db.widest = 0;
  db.holdOffset = undefined;
  db.failOnce.clear();
  db.rows = [];
  publishWorkflowHost();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const fill = (count: number, name = "Tickets"): Row[] =>
  Array.from({ length: count }, (_, index) => ({ id: `e${index}`, name: `${name} ${index}` }));

const holdAt = (offset: number) => {
  let release!: () => void;
  db.holdOffset = { offset, until: new Promise<void>((resolve) => (release = resolve)) };
  return () => release();
};

async function open({ term }: { term: string }) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 300_000 } } });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderWithDesignSystem(
    <QueryClientProvider client={client}>
      <ExperimentsPage />
    </QueryClientProvider>,
  );
  const box = await screen.findByRole("searchbox", { name: "Search experiments" });
  await user.type(box, term);
  return { user, client, box };
}

const noMatch = () => screen.queryByText("No experiments match these filters.");

describe("given a search over more experiments than one page", () => {
  /** @scenario A search reads the list in bounded pages, one after the other */
  it("reads them 100 at a time, one page after the other, up to 1,000", async () => {
    db.rows = fill(1_500);
    await open({ term: "tickets" });
    await screen.findByText(/Showing the first 1,000 of 1,500 experiments/);
    expect(db.offsets.filter((offset) => offset > 0)).toEqual([
      100, 200, 300, 400, 500, 600, 700, 800, 900,
    ]);
    expect(db.widest).toBe(1);
  });

  /** @scenario A search reads the list in bounded pages, one after the other */
  it("asks for no further page once the search is reset", async () => {
    db.rows = fill(500);
    const release = holdAt(100);
    const { user } = await open({ term: "tickets" });
    await waitFor(() => expect(db.offsets).toContain(100));
    await user.click(screen.getByRole("button", { name: "Reset" }));
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(db.offsets).not.toContain(200);
  });

  /** @scenario A search says it is still reading until every page is in */
  it("never says nothing matches nor shows a final count while pages are on their way", async () => {
    db.rows = [
      ...fill(100, "Alpha"),
      ...fill(1_400, "Beta").map((row) => ({ ...row, id: `b${row.id}` })),
    ];
    const release = holdAt(100);
    await open({ term: "beta" });
    await screen.findByText(/Reading more experiments/);
    expect(noMatch()).toBeNull();
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    release();
    await screen.findByText(/Showing the first 1,000 of 1,500 experiments/);
    expect(screen.queryByText(/Reading more experiments/)).toBeNull();
    expect(noMatch()).toBeNull();
  });

  /** @scenario A search says it is still reading until every page is in */
  it("reads the count as so far while later pages load", async () => {
    db.rows = fill(500);
    const release = holdAt(100);
    await open({ term: "tickets" });
    await screen.findByText(/experiments so far/);
    release();
    await waitFor(() => expect(screen.queryByText(/experiments so far/)).toBeNull());
  });

  /** @scenario A search says it is still reading until every page is in */
  it("keeps the new search's matches, and the loading line, when the search changes mid-load", async () => {
    db.rows = [
      ...fill(100, "Alpha"),
      ...fill(400, "Beta").map((row) => ({ ...row, id: `b${row.id}` })),
    ];
    const release = holdAt(100);
    const { user, box } = await open({ term: "alpha" });
    await screen.findByText(/Reading more experiments/);
    await user.clear(box);
    await user.type(box, "beta");
    expect(screen.getByText(/Reading more experiments/)).toBeTruthy();
    expect(noMatch()).toBeNull();
    expect(screen.queryByText("Alpha 1")).toBeNull();
    release();
    await screen.findByText("Beta 1");
  });

  /** @scenario A page that fails keeps what was read and can be tried again */
  it("keeps the rows already read and offers Try again when a later page fails", async () => {
    db.rows = fill(500);
    db.failOnce.add(200);
    const { user } = await open({ term: "tickets" });
    await screen.findByText("Couldn't read every experiment");
    expect(screen.getByText("Tickets 1")).toBeTruthy();
    expect(screen.queryByText(/Reading more experiments/)).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    await waitFor(() => expect(screen.queryByText("Couldn't read every experiment")).toBeNull());
    expect(db.offsets.filter((offset) => offset === 400).length).toBe(1);
    expect(db.widest).toBe(1);
  });
});

describe("given an experiment deleted while a search holds later pages", () => {
  /** @scenario A search reads the list in bounded pages, one after the other */
  it("does not bring the deleted row back from a later page", async () => {
    db.rows = fill(500).map((row) => (row.id === "e250" ? { ...row, name: "Zulu one" } : row));
    await open({ term: "zulu" });
    await screen.findByText("Zulu one");
    act(() => doubles.deleted?.onSuccess(undefined, { experimentId: "e250" }));
    await waitFor(() => expect(screen.queryByText("Zulu one")).toBeNull());
  });
});

describe("given run hints while a search is open", () => {
  /** @scenario A read hint refetches the first page of a search, not every page together */
  it("reads the first page once for two hints within 15 seconds, then the rest one by one", async () => {
    db.rows = fill(400);
    const { client } = await open({ term: "tickets" });
    await screen.findByText(/Tickets 399|experiments/);
    await waitFor(() => expect(db.inFlight).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 20));
    db.offsets = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let hint!: (value: unknown) => void;
    // The host's real hint path; only the server's stream is replaced by this handle.
    const stop = startUiQueryHints({
      queryClient: client,
      stream: ({ onHint }) => {
        hint = onHint;
        return () => void 0;
      },
      channel: undefined,
    });
    const path = "experiments.getAllForEvaluationsList";
    await act(async () => {
      hint({ path });
      hint({ path });
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(db.offsets.filter((offset) => offset === 0)).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(db.offsets.filter((offset) => offset > 0)).toEqual([100, 200, 300]);
    expect(db.widest).toBe(1);
    stop();
  });
});
