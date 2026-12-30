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
  /** The project the page is open on. */
  project: { id: "project_1", slug: "proj" },
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: {}, pathname: "", isReady: true, push: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: db.project }),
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
  db.project = { id: "project_1", slug: "proj" };
  db.rows = [];
  publishWorkflowHost();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const fill = (count: number, name = "Tickets"): Row[] =>
  Array.from({ length: count }, (_, index) => ({ id: `e${index}`, name: `${name} ${index}` }));

const named = (rows: Row[], id: string, name: string) =>
  rows.map((row) => (row.id === id ? { ...row, name } : row));

const holdAt = (offset: number) => {
  let release!: () => void;
  db.holdOffset = { offset, until: new Promise<void>((resolve) => (release = resolve)) };
  return () => release();
};

async function openForSwitch() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 300_000 } } });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const view = renderWithDesignSystem(
    <QueryClientProvider client={client}>
      <ExperimentsPage />
    </QueryClientProvider>,
  );
  await user.type(await screen.findByRole("searchbox", { name: "Search experiments" }), "zulu");
  return {
    client,
    rerender: (next: QueryClient) =>
      view.rerender(
        <QueryClientProvider client={next}>
          <ExperimentsPage />
        </QueryClientProvider>,
      ),
  };
}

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
  it("keeps the rows of the pages read before a failing one, and Try again carries on", async () => {
    db.rows = named(fill(500), "e150", "Zulu one");
    db.failOnce.add(200);
    const { user } = await open({ term: "zulu" });
    await screen.findByText("Couldn't read every experiment");
    expect(screen.getByText("Zulu one")).toBeTruthy();
    expect(screen.queryByText(/Reading more experiments/)).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    await waitFor(() => expect(screen.queryByText("Couldn't read every experiment")).toBeNull());
    expect(screen.getByText("Zulu one")).toBeTruthy();
    expect(db.offsets.filter((offset) => offset === 400).length).toBe(1);
    expect(db.widest).toBe(1);
  });

  /** @scenario A search says it is still reading until every page is in */
  it("counts groups so far while a page is held, and drops it once every page is in", async () => {
    db.rows = fill(500);
    const release = holdAt(100);
    const { user } = await open({ term: "tickets" });
    await user.click(await screen.findByRole("radio", { name: "How it ran" }));
    await screen.findByText(/^\d+ experiments so far$/);
    release();
    await waitFor(() => expect(screen.queryByText(/experiments so far/)).toBeNull());
    expect(screen.getAllByText(/^\d+ experiments$/).length).toBeGreaterThan(0);
  });
});

describe("given a project switch while a search holds later pages", () => {
  /** @scenario A search says it is still reading until every page is in */
  it("shows no row of the earlier project", async () => {
    db.rows = named(fill(500), "e450", "Zulu one");
    const { client, rerender } = await openForSwitch();
    await screen.findByText("Zulu one");
    db.project = { id: "project_2", slug: "other" };
    db.rows = named(named(fill(500, "Yankee"), "e450", "Yankee one"), "e5", "Zulu two");
    const release = holdAt(100);
    rerender(client);
    await screen.findByText("Zulu two");
    await waitFor(() => expect(db.offsets.slice(-1)).toEqual([100]));
    expect(screen.queryByText("Zulu one")).toBeNull();
    release();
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

/** The host's real hint path; only the server's stream is replaced by this handle. */
function followHints(client: QueryClient) {
  let hint!: (value: unknown) => void;
  const stop = startUiQueryHints({
    queryClient: client,
    stream: ({ onHint }) => {
      hint = onHint;
      return () => void 0;
    },
    channel: undefined,
  });
  const send = () => hint({ path: "experiments.getAllForEvaluationsList" });
  return { send, stop };
}

const firstPageReads = () => db.offsets.filter((offset) => offset === 0).length;

async function settled() {
  await waitFor(() => expect(db.inFlight).toBe(0));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("given run hints while a search is open", () => {
  /** @scenario A read hint refetches the first page of a search, not every page together */
  it("reads the first page once for hints inside the 15 second gap, then the rest in turn", async () => {
    db.rows = fill(400);
    const { client } = await open({ term: "tickets" });
    await screen.findByText(/experiments/);
    await settled();
    db.offsets = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { send, stop } = followHints(client);
    await act(async () => {
      send();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(firstPageReads()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(db.offsets.filter((offset) => offset > 0)).toEqual([100, 200, 300]);
    db.offsets = [];
    await act(async () => {
      send();
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(firstPageReads()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(firstPageReads()).toBe(1);
    expect(db.widest).toBe(1);
    stop();
  });

  /** @scenario A page that fails keeps what was read and can be tried again */
  it("keeps rows shown from a later page when a hint's re-read fails part way", async () => {
    db.rows = named(fill(500), "e450", "Zulu one");
    const { client } = await open({ term: "zulu" });
    await screen.findByText("Zulu one");
    await settled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { send, stop } = followHints(client);
    db.failOnce.add(200);
    await act(async () => {
      send();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    vi.useRealTimers();
    await screen.findByText("Couldn't read every experiment");
    expect(screen.getByText("Zulu one")).toBeTruthy();
    stop();
  });

  /** One hint, with the page at `failing` failing its read. */
  async function hintWithFailure({ client, failing }: { client: QueryClient; failing?: number }) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { send, stop } = followHints(client);
    if (failing !== undefined) db.failOnce.add(failing);
    await act(async () => {
      send();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    vi.useRealTimers();
    return stop;
  }

  /** @scenario A page that fails keeps what was read and can be tried again */
  it("shows the newer of two copies of a row when a re-read fails part way", async () => {
    db.rows = named(fill(500), "e150", "Zulu old");
    const { client } = await open({ term: "zulu" });
    await screen.findByText("Zulu old");
    await settled();
    db.rows = named(db.rows, "e150", "Zulu new");
    const stop = await hintWithFailure({ client, failing: 200 });
    await screen.findByText("Couldn't read every experiment");
    expect(screen.getByText("Zulu new")).toBeTruthy();
    expect(screen.queryByText("Zulu old")).toBeNull();
    stop();
  });

  /** @scenario A read hint refetches the first page of a search, not every page together */
  it("drops the later pages once the list fits one page", async () => {
    db.rows = named(fill(500), "e450", "Zulu one");
    const { client } = await open({ term: "zulu" });
    await screen.findByText("Zulu one");
    await settled();
    db.rows = named(fill(80), "e5", "Zulu two");
    const stop = await hintWithFailure({ client });
    await screen.findByText("Zulu two");
    expect(screen.queryByText("Zulu one")).toBeNull();
    stop();
  });

  /** @scenario A page that fails keeps what was read and can be tried again */
  it("does not bring back a row deleted while a failing re-read was on its way", async () => {
    db.rows = named(fill(500), "e450", "Zulu one");
    const { client } = await open({ term: "zulu" });
    await screen.findByText("Zulu one");
    await settled();
    const release = holdAt(200);
    const stop = await hintWithFailure({ client, failing: 200 });
    act(() => doubles.deleted?.onSuccess(undefined, { experimentId: "e450" }));
    release();
    await screen.findByText("Couldn't read every experiment");
    expect(screen.queryByText("Zulu one")).toBeNull();
    stop();
  });
});
