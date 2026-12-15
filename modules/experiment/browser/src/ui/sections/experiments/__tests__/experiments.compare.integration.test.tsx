/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-compare-page.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { WORKFLOW_HOST_SLICE, type WorkflowHostSlice } from "@langwatch/workflow-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  project: { id: "project_1", slug: "proj" },
  rows: [] as unknown[],
  runs: {} as Record<string, unknown[]>,
  /** Experiments whose runs call fails. */
  failing: new Set<string>(),
  setups: {} as Record<string, unknown>,
  /** Setups that have not answered yet. */
  heldSetups: new Set<string>(),
  /** Each (procedure, experiment) the comparison asked for, once. */
  asked: new Set<string>(),
  /** The projects the comparison asked in. */
  askedIn: new Set<string>(),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: {}, pathname: "", isReady: true, push: () => void 0 }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: server.project }),
}));
/** The API is doubled at its boundary: a procedure the page was not meant to call throws. */
vi.mock("../../../../behavior/experiment-api.ts", async () => {
  const { createApiFixture } = await import("@langwatch/test-harness/api-fixture");
  const fixture = <Shape extends object>(shape: Shape) => createApiFixture(shape, "experiment API");
  const mutation = () => ({ mutate: () => void 0, mutateAsync: () => void 0, isPending: false });
  type Ask = { procedure: string; id: string; enabled: boolean };
  const ask =
    (procedure: string, id: string) =>
    (_input: unknown, options: { enabled: boolean }): Ask => {
      if (options.enabled) server.asked.add(`${procedure}:${id}`);
      return { procedure, id, enabled: options.enabled };
    };
  const answer = ({ procedure, id, enabled }: Ask) => {
    if (!enabled) return { data: undefined, isError: false, isPending: true };
    if (procedure === "runs") {
      return server.failing.has(id)
        ? { data: undefined, isError: true, isPending: false }
        : { data: { runs: server.runs[id] ?? [] }, isError: false, isPending: false };
    }
    if (server.heldSetups.has(id)) return { data: undefined, isError: false, isPending: true };
    return { data: { workbenchState: server.setups[id] }, isError: false, isPending: false };
  };
  return {
    experimentApi: fixture({
      useUtils: () =>
        fixture({
          experiments: fixture({
            getAllForEvaluationsList: fixture({
              invalidate: () => void 0,
              setQueriesData: () => void 0,
              fetch: () =>
                Promise.resolve({ experiments: server.rows, totalHits: server.rows.length }),
            }),
            getExperimentBatchEvaluationRuns: fixture({
              invalidate: () => void 0,
              fetch: () => Promise.resolve(),
            }),
          }),
        }),
      useQueries: (build: (t: unknown) => Ask[]) =>
        build({
          experiments: {
            getExperimentBatchEvaluationRuns: (input: { experimentId: string }, options: never) =>
              ask("runs", input.experimentId)(input, options),
            getEvaluationsV3BySlug: (input: { experimentSlug: string }, options: never) =>
              ask("setup", input.experimentSlug)(input, options),
          },
        }).map(answer),
      experiments: fixture({
        getAllForEvaluationsList: fixture({
          useQuery: () => ({
            isLoading: false,
            isFetching: false,
            isError: false,
            data: { experiments: server.rows, totalHits: server.rows.length },
            refetch: () => void 0,
          }),
        }),
        getExperimentBatchEvaluationRuns: fixture({
          useQuery: ({ experimentId }: { experimentId: string }) => ({
            isLoading: false,
            isFetching: false,
            fetchStatus: "idle",
            isSuccess: true,
            isError: false,
            refetch: () => void 0,
            data: { runs: server.runs[experimentId] ?? [] },
          }),
        }),
        /** Only an open row reads its setup; the list's rows never open here. */
        getEvaluationsV3BySlug: fixture({ useQuery: () => ({ data: undefined }) }),
        deleteExperiment: fixture({
          useMutation: (options?: { onSuccess?: (data: unknown, input: unknown) => void }) => ({
            mutate: (
              input: { experimentId: string },
              call?: { onSuccess?: () => void; onSettled?: () => void },
            ) => {
              server.rows = server.rows.filter(
                (row) => (row as { id: string }).id !== input.experimentId,
              );
              options?.onSuccess?.(undefined, input);
              call?.onSuccess?.();
              call?.onSettled?.();
            },
            isPending: false,
          }),
        }),
        copy: fixture({ useMutation: mutation }),
        saveEvaluationsV3: fixture({ useMutation: mutation }),
      }),
    }),
  };
});

import ExperimentsPage from "../experiments.screen.tsx";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const Page = () => {
  "use no memo";
  return (
    <QueryClientProvider client={queryClient}>
      <ExperimentsPage />
    </QueryClientProvider>
  );
};

const runOf = ({
  n = 1,
  passed,
  items = 200,
  decided = items,
}: {
  n?: number;
  passed: number;
  items?: number;
  decided?: number;
}) => ({
  experimentId: "e",
  runId: `r${n}`,
  workflowVersion: null,
  timestamps: { createdAt: n * 1000, updatedAt: n * 1000, finishedAt: n * 1000 + 1 },
  progress: items,
  total: items,
  targets: [{ id: "t", name: "t", type: "prompt" }],
  summary: {
    datasetCost: 0.4,
    evaluationsCost: 0.1,
    datasetAverageDuration: 900,
    evaluations: {
      c: { name: "correct", averageScore: passed, averagePassed: passed, decidedItems: decided },
    },
  },
});

const SHARED_DATASET = { id: "d1", name: "Tickets" };

const listRow = ({
  id,
  runs,
  dataset = SHARED_DATASET,
  overrides = {},
}: {
  id: string;
  runs: ReturnType<typeof runOf>[];
  /** Null: an experiment that recorded none. */
  dataset?: { id: string; name: string } | null;
  overrides?: Record<string, unknown>;
}) => ({
  id,
  slug: `slug-${id}`,
  name: `Experiment ${id}`,
  type: "BATCH_EVALUATION_V2",
  createdAt: new Date(0),
  archivedAt: null,
  projectId: "project_1",
  updatedAt: 0,
  workflowId: null,
  workbenchState: null,
  ...(dataset === null ? {} : { dataset }),
  runsSummary: {
    count: runs.length,
    primaryMetric: null,
    latestRun: { timestamps: runs.at(-1)!.timestamps },
  },
  ...overrides,
});

function serve(
  specs: {
    id: string;
    passed: number;
    items?: number;
    decided?: number;
    dataset?: { id: string; name: string } | null;
  }[],
) {
  server.rows = specs.map((spec) => {
    const runs = [runOf({ passed: spec.passed, items: spec.items, decided: spec.decided })];
    server.runs[spec.id] = runs;
    return listRow({ id: spec.id, runs, ...("dataset" in spec ? { dataset: spec.dataset } : {}) });
  });
}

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
  queryClient.clear();
  server.rows = [];
  server.runs = {};
  server.failing = new Set();
  server.setups = {};
  server.heldSetups = new Set();
  server.asked = new Set();
  server.askedIn = new Set();
  server.project = { id: "project_1", slug: "proj" };
  publishWorkflowHost();
});
afterEach(cleanup);

const tick = (user: ReturnType<typeof userEvent.setup>, id: string) =>
  user.click(screen.getByRole("checkbox", { name: `Select Experiment ${id} to compare` }));

async function compare(user: ReturnType<typeof userEvent.setup>, ids: string[]) {
  for (const id of ids) await tick(user, id);
  await user.click(screen.getByRole("button", { name: "Compare" }));
}

describe("given the experiments list with experiments to compare", () => {
  const user = () => userEvent.setup({ pointerEventsCheck: 0 });

  /** @scenario Ticking experiments offers a comparison */
  it("offers a comparison once experiments are ticked, and none before", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    await tick(actor, "e1");
    expect(screen.getByRole("button", { name: "Compare" }).hasAttribute("disabled")).toBe(true);
    await tick(actor, "e2");
    const bar = screen.getByRole("region", { name: "Comparison" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Compare" }).hasAttribute("disabled")).toBe(
      false,
    );
    await actor.click(within(bar).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
  });

  /** @scenario Picking is capped at five experiments */
  it("disables the other boxes once five are ticked and says why", async () => {
    serve(Array.from({ length: 6 }, (_, at) => ({ id: `e${at + 1}`, passed: 0.5 })));
    const actor = user();
    renderWithDesignSystem(<Page />);
    for (const id of ["e1", "e2", "e3", "e4", "e5"]) await tick(actor, id);
    const sixth = screen.getByRole("checkbox", { name: "Select Experiment e6 to compare" });
    expect(sixth.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTitle("Compare up to 5 experiments at once")).toBeTruthy();
    expect(screen.getByText("5 selected")).toBeTruthy();
    expect(screen.getByText("5 is the most you can compare")).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Select Experiment e1 to compare" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  /** @scenario A comparison has a column per experiment and rows for what decides */
  it("draws a column per experiment with the primary scorer, cost, latency, items and dataset", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: /Experiment e2/ })).toBeTruthy();
    const rowOf = (label: RegExp) =>
      within(table).getByRole("rowheader", { name: label }).closest("tr")!;
    expect(within(rowOf(/correct pass rate/)).getByText("90.0%")).toBeTruthy();
    expect(within(rowOf(/correct pass rate/)).getByText("70.0%")).toBeTruthy();
    expect(within(rowOf(/Cost/)).getAllByText("$0.50")).toHaveLength(2);
    expect(within(rowOf(/Latency/)).getAllByText("900ms")).toHaveLength(2);
    expect(within(rowOf(/Items/)).getAllByText("200")).toHaveLength(2);
    expect(within(rowOf(/Dataset/)).getAllByText("Tickets")).toHaveLength(2);
    expect(screen.getByText("Experiment e1 leads on correct pass rate, 90.0%")).toBeTruthy();
    expect(within(table).getAllByText("Best")).toHaveLength(1);
  });

  /** @scenario Different datasets cannot be compared */
  it("names no best one and says both datasets when they differ", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7, dataset: { id: "d2", name: "Refunds" } },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText("These cannot be ranked against each other")).toBeTruthy();
    expect(screen.getByText(/different datasets: Tickets, Refunds/)).toBeTruthy();
    expect(screen.queryByText("Best")).toBeNull();
  });

  /** @scenario A dataset nobody recorded cannot be confirmed as the same */
  it("says an SDK experiment's dataset is not recorded", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7, dataset: null },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText(/dataset is not recorded for Experiment e2/)).toBeTruthy();
    expect(screen.queryByText("Best")).toBeNull();
  });

  /** @scenario A column says when fewer items were scored than run */
  it("says how many items were scored where fewer than ran", async () => {
    serve([
      { id: "e1", passed: 0.9, decided: 180 },
      { id: "e2", passed: 0.7 },
    ]);
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    const items = within(table).getByRole("rowheader", { name: /Items/ }).closest("tr")!;
    expect(within(items).getByText("200, 180 scored")).toBeTruthy();
    expect(within(items).getAllByText(/200/)).toHaveLength(2);
  });

  /** @scenario Different item counts cannot be compared */
  it("says the item counts differ", async () => {
    serve([
      { id: "e1", passed: 0.9, items: 100 },
      { id: "e2", passed: 0.7, items: 120 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText(/different item counts: 100, 120/)).toBeTruthy();
  });

  /** @scenario A pick survives a search or another page */
  it("keeps a ticked experiment as a column after a search hides its row", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await actor.type(
      screen.getByRole("searchbox", { name: "Search experiments" }),
      "Experiment e2",
    );
    expect(screen.queryByRole("checkbox", { name: "Select Experiment e1 to compare" })).toBeNull();
    await tick(actor, "e2");
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
  });

  /** @scenario Picks belong to their project */
  it("keeps picks per project and closes the comparison when the project changes", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByRole("table", { name: "Experiments side by side" })).toBeTruthy();
    server.asked = new Set();
    server.askedIn = new Set();
    server.project = { id: "project_2", slug: "other" };
    view.rerender(<Page />);
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    expect(server.askedIn.has("project_1")).toBe(false);
    server.project = { id: "project_1", slug: "proj" };
    view.rerender(<Page />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
  });

  /** @scenario A deleted experiment leaves the picks */
  it("takes a deleted experiment out of the picks, whichever page it was ticked on", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await tick(actor, "e2");
    await tick(actor, "e3");
    await actor.click(screen.getByRole("button", { name: "Actions for Experiment e2" }));
    await actor.click(screen.getByRole("menuitem", { name: /Delete/ }));
    await actor.click(screen.getByRole("button", { name: "Delete" }));
    view.rerender(<Page />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).queryByRole("columnheader", { name: /Experiment e2/ })).toBeNull();
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: /Experiment e3/ })).toBeTruthy();
  });

  /** @scenario The comparison reads the runs once per experiment */
  it("reads each experiment's runs once and no run items", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.5 },
    ]);
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    expect([...server.asked].toSorted()).toEqual(["runs:e1", "runs:e2", "runs:e3"]);
  });

  /** @scenario A workbench experiment with no listed dataset reads its setup */
  it("reads the setup of a workbench experiment and shows its saved dataset", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 0
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.setups["slug-e1"] = {
      activeDatasetId: "local",
      datasets: [{ id: "local", name: "Tickets", type: "saved", datasetId: "d1" }],
    };
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    expect([...server.asked].toSorted()).toEqual(["runs:e1", "runs:e2", "setup:slug-e1"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getAllByText("Tickets")).toHaveLength(2);
    expect(screen.getByText("Experiment e1 leads on correct pass rate, 90.0%")).toBeTruthy();
  });

  /** @scenario A workbench experiment with no listed dataset reads its setup */
  it("draws no verdict while a setup is still on its way", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 0
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.heldSetups.add("slug-e1");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    expect(screen.queryByText(/not recorded/)).toBeNull();
    expect(screen.queryByText("Best")).toBeNull();
    expect(screen.queryByText(/leads on/)).toBeNull();
    expect(screen.queryByText("Nothing to compare yet")).toBeNull();
  });

  /** @scenario Ticking experiments offers a comparison */
  it("does not open the row when its box is ticked", async () => {
    serve([{ id: "e1", passed: 0.9 }]);
    renderWithDesignSystem(<Page />);
    const box = screen.getByRole("checkbox", { name: "Select Experiment e1 to compare" });
    // A person clicks the visible box, which is the label around the input.
    await user().click(box.closest("label") as HTMLElement);
    expect(box).toHaveProperty("checked", true);
    expect(screen.queryByTestId("experiment-details-e1")).toBeNull();
  });

  /** @scenario A failed read is shown as failed, never as empty */
  it("marks the column whose runs failed and still shows the others", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    server.failing.add("e2");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    expect(screen.getByText("Could not load its runs")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("90.0%")).toBeTruthy();
    expect(within(table).queryByText("70.0%")).toBeNull();
  });

  /** @scenario The comparison can be left and reopened from the keyboard */
  it("goes back to the list with the pick kept and focus on Compare", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(document.activeElement?.textContent).toBe("Compare experiments");
    await actor.keyboard("{Tab}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to experiments" }),
    );
    await actor.keyboard("{Enter}");
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Compare" }));
  });
});
