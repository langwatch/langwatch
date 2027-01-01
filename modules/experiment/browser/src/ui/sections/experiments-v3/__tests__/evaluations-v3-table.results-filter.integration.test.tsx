/**
 * The results filter, sort and rerun-failed on the workbench table.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { FetchSSERefusedError } from "@langwatch/browser-host/fetch-sse";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { Toaster, toaster } from "@langwatch/design-system/toaster";
import { extractPersistedState, type ExecutionRequest } from "@langwatch/experiment-contract";
import { act, cleanup, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEvaluationsV3Store } from "../../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import { useExecuteEvaluation } from "../../../../behavior/experiments-v3/use-execute-evaluation.ts";
import { useResultsView } from "../../../../behavior/experiments-v3/use-results-view.ts";
import type {
  DatasetReference,
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../../../model/experiments-v3/types.ts";
import { EvaluationsV3Table } from "../evaluations-v3-table.tsx";

const sse = vi.hoisted(() => ({
  requests: [] as ExecutionRequest[],
  respond: undefined as undefined | ((payload: ExecutionRequest) => unknown[]),
  /** Keeps the requests made meanwhile open until it resolves. */
  hold: undefined as undefined | Promise<void>,
}));
const errors = vi.hoisted(() => ({ showErrorToast: vi.fn() }));

// The network boundary: the real run handlers and execute hook run against scripted events.
vi.mock("@langwatch/browser-host/fetch-sse", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchSSE: async ({
    payload,
    onEvent,
    shouldStopProcessing,
    onError,
  }: {
    payload: ExecutionRequest;
    onEvent: (event: unknown) => void;
    shouldStopProcessing?: (event: unknown) => boolean;
    onError?: (error: unknown) => void;
  }) => {
    sse.requests.push(payload);
    await sse.hold;
    try {
      for (const event of sse.respond?.(payload) ?? [STARTED, DONE]) {
        onEvent(event);
        if (shouldStopProcessing?.(event)) return;
      }
    } catch (error) {
      onError?.(error);
    }
  },
}));

vi.mock("@langwatch/browser-host/errors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast: errors.showErrorToast,
}));

vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => undefined,
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "test-project", slug: "test-project" },
  }),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    openDrawer: vi.fn(),
    closeDrawer: vi.fn(),
    drawerOpen: () => false,
  }),
  useDrawerParams: () => ({}),
  getComplexProps: () => ({}),
  setFlowCallbacks: vi.fn(),
}));

vi.mock("../../../../behavior/experiments-v3/use-latest-prompt-version.ts", () => ({
  useLatestPromptVersion: () => ({
    currentVersion: undefined,
    latestVersion: undefined,
    isOutdated: false,
    isLoading: false,
    nextVersion: undefined,
  }),
}));

vi.mock("../../../../behavior/experiments-v3/use-target-name.ts", () => {
  const useTargetName = (_target: { id: string }) => "wf agent";
  return {
    useTargetName,
    useTargetNames: (targets: ({ id: string } | undefined)[]) =>
      targets.map((target) => (target ? useTargetName(target) : "")),
  };
});
vi.mock("../../../../behavior/experiments-v3/use-evaluator-name.ts", () => ({
  useEvaluatorName: () => "Exact Match",
  useEvaluatorNames: () => new Map(),
  useCodeEvaluatorIds: () => new Set(),
}));

// Each client exposes only what the table calls; any other call fails by name.
const clients = await vi.hoisted(async () => {
  const { createApiFixture } = await import("@langwatch/test-harness/api-fixture");
  type Query = { useQuery: () => { data: unknown; isLoading: boolean } };
  type Mutation = { useMutation: () => { mutate: () => void } };
  const query = (name: string, data: unknown = []) =>
    createApiFixture<Query>({ useQuery: () => ({ data, isLoading: false }) }, name);
  type Fetch = { fetch: () => Promise<null> };
  type Utils = {
    agents: { getById: Fetch };
    prompts: { getByIdOrHandle: Fetch };
    evaluators: { getById: Fetch };
  };
  const fetchNull = (name: string) => createApiFixture<Fetch>({ fetch: async () => null }, name);
  const utils = () =>
    createApiFixture<Utils>(
      {
        agents: createApiFixture({ getById: fetchNull("agents.getById") }, "agents"),
        prompts: createApiFixture(
          { getByIdOrHandle: fetchNull("prompts.getByIdOrHandle") },
          "prompts",
        ),
        evaluators: createApiFixture({ getById: fetchNull("evaluators.getById") }, "evaluators"),
      },
      "utils",
    );
  const mutation = (name: string) =>
    createApiFixture<Mutation>({ useMutation: () => ({ mutate: () => undefined }) }, name);
  return {
    experimentApi: createApiFixture<{ useUtils: () => Utils; agents: { getAll: Query } }>(
      { useUtils: utils, agents: createApiFixture({ getAll: query("agents.getAll") }, "agents") },
      "experimentApi",
    ),
    datasetClient: createApiFixture<{
      useUtils: () => Utils;
      datasetRecord: { getAll: Query; update: Mutation; deleteMany: Mutation };
    }>(
      {
        useUtils: utils,
        datasetRecord: createApiFixture(
          {
            getAll: query("datasetRecord.getAll", null),
            update: mutation("datasetRecord.update"),
            deleteMany: mutation("datasetRecord.deleteMany"),
          },
          "datasetRecord",
        ),
      },
      "datasetClient",
    ),
    evaluatorClient: createApiFixture<{ useUtils: () => Utils; evaluators: { getAll: Query } }>(
      {
        useUtils: utils,
        evaluators: createApiFixture({ getAll: query("evaluators.getAll") }, "evaluators"),
      },
      "evaluatorClient",
    ),
    promptClient: createApiFixture<{
      useUtils: () => Utils;
      prompts: { getAllPromptsForProject: Query };
    }>(
      {
        useUtils: utils,
        prompts: createApiFixture(
          { getAllPromptsForProject: query("prompts.getAllPromptsForProject") },
          "prompts",
        ),
      },
      "promptClient",
    ),
  };
});

vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: clients.experimentApi,
}));
vi.mock("@langwatch/dataset-client", () => ({ datasetClient: clients.datasetClient }));
vi.mock("@langwatch/evaluator-client", () => ({ evaluatorClient: clients.evaluatorClient }));
vi.mock("@langwatch/prompt-client", () => ({
  PromptEditorDrawerToken: { id: "promptEditor" },
  promptClient: clients.promptClient,
}));

vi.mock("../../../../behavior/experiments-v3/lent-dataset-capabilities.tsx", () => ({
  AddOrEditDatasetDrawer: () => null,
  DatasetRecordSync: () => null,
}));

const STARTED = { type: "execution_started", runId: "run-1", total: 2 };
const DONE = {
  type: "done",
  summary: {
    runId: "run-1",
    totalCells: 2,
    completedCells: 2,
    failedCells: 0,
    duration: 1,
    timestamps: { startedAt: 0 },
  },
};
const verdictEvent = ({
  row,
  targetId = "target-a",
  passed: isPassed,
}: {
  row: number;
  targetId?: string;
  passed: boolean;
}) => ({
  type: "evaluator_result",
  rowIndex: row,
  targetId,
  evaluatorId: "evaluator-1",
  result: { status: "processed", passed: isPassed },
});

const ROWS = 8;
const FAILED_ON_A = [3, 7];

const target = (id: string): TargetConfig => ({
  id,
  type: "agent",
  agentType: "workflow",
  dbAgentId: `agent-${id}`,
  inputs: [{ identifier: "input", type: "str" }],
  outputs: [{ identifier: "output", type: "str" }],
  mappings: {},
});

const evaluator = (): EvaluatorConfig => ({
  id: "evaluator-1",
  evaluatorType: "langevals/exact_match",
  dbEvaluatorId: "db-eval-1",
  inputs: [{ identifier: "output", type: "str" }],
  mappings: {},
});

const columns = [{ id: "question", name: "question", type: "string" as const }];
const dataset = (id = "test-data", prefix = "q"): DatasetReference => ({
  id,
  name: id,
  type: "inline",
  columns,
  inline: {
    columns,
    records: { question: Array.from({ length: ROWS }, (_, i) => `${prefix}${i}`) },
  },
});

const verdicts = (failedRows: number[]) =>
  Array.from({ length: ROWS }, (_, i) => ({
    status: "processed",
    passed: !failedRows.includes(i),
  }));

const resultsWith = ({
  failedOnA = FAILED_ON_A,
  failedOnB = [] as number[],
}: { failedOnA?: number[]; failedOnB?: number[] } = {}): EvaluationResults => ({
  status: "idle",
  targetOutputs: {
    "target-a": Array.from({ length: ROWS }, () => "out"),
    "target-b": Array.from({ length: ROWS }, () => "out"),
  },
  targetMetadata: {},
  errors: {},
  evaluatorResults: {
    "target-a": { "evaluator-1": verdicts(failedOnA) },
    "target-b": { "evaluator-1": verdicts(failedOnB) },
  },
});

const seed = (results?: EvaluationResults) => {
  useEvaluationsV3Store.setState({
    targets: [target("target-a"), target("target-b")],
    datasets: [dataset(), dataset("other-data", "z")],
    activeDatasetId: "test-data",
    evaluators: [evaluator()],
    ...(results ? { results } : {}),
  });
};

const shownRowIndices = () =>
  Array.from(document.querySelectorAll("tbody tr[data-index]")).map((row) =>
    Number(row.getAttribute("data-index")),
  );

const openControl = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByTestId("results-view-trigger"));
};

const choose = async (user: ReturnType<typeof userEvent.setup>, testId: string) => {
  await openControl(user);
  await user.click(await screen.findByTestId(testId));
};

const renderTable = () =>
  renderWithDesignSystem(
    <>
      <Toaster />
      <EvaluationsV3Table disableVirtualization />
    </>,
  );

/** What a load of another experiment puts in the store: its id and its own results. */
const openedAnother = (experimentId: string) => ({
  experimentId,
  results: resultsWith({ failedOnA: [3, 7], failedOnB: [7] }),
});

const lastScope = () => sse.requests.at(-1)?.scope;

/** Waits for the run's cells to be released, then lets the report step run. */
const runEnded = async () => {
  await waitFor(() =>
    expect(useEvaluationsV3Store.getState().results.executingCells).toBeUndefined(),
  );
  await act(async () => {
    await Promise.resolve();
  });
};

describe("Workbench results filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sse.requests = [];
    sse.hold = undefined;
    sse.respond = undefined;
    toaster.remove();
    useEvaluationsV3Store.getState().reset();
  });

  afterEach(() => {
    cleanup();
  });

  describe("given a run with failures on target A", () => {
    beforeEach(() => seed(resultsWith()));

    /** @scenario "The results filter shows counts for all, failed and passed rows" */
    it("shows counts for all, failed and passed rows", async () => {
      const user = userEvent.setup();
      renderTable();

      await openControl(user);

      expect(await screen.findByTestId("results-view-status-all")).toHaveTextContent(
        "All rows (8)",
      );
      expect(screen.getByTestId("results-view-status-failed")).toHaveTextContent("Failed (2)");
      expect(screen.getByTestId("results-view-status-passed")).toHaveTextContent("Passed (6)");
    });

    /** @scenario "Filtering to failed rows hides passing rows" */
    it("shows only the failed rows under their dataset numbers", async () => {
      const user = userEvent.setup();
      renderTable();
      expect(shownRowIndices()).toContain(0);

      await choose(user, "results-view-status-failed");

      expect(shownRowIndices()).toEqual(FAILED_ON_A);
      expect(screen.getByTestId("results-view-summary")).toHaveTextContent(
        "Failed on any target · 2 of 8",
      );
    });

    /** @scenario "Editing a cell while filtered edits the right dataset row" */
    it("edits dataset row 3 from the first shown row", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");

      const firstShown = document.querySelector("tbody tr[data-index]") as HTMLElement;
      await user.dblClick(within(firstShown).getByText("q3"));
      await user.keyboard("{Control>}a{/Control}edited{Enter}");

      const records = useEvaluationsV3Store.getState().datasets[0]!.inline!.records.question!;
      expect(records[3]).toBe("edited");
      expect(records[0]).toBe("q0");
    });

    /** @scenario "Running selected rows while filtered runs the right dataset rows" */
    it("runs dataset rows 3 and 7 when both shown rows are selected", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");

      await user.click(screen.getAllByRole("checkbox")[0]!);
      await user.click(await screen.findByTestId("selection-run-btn"));

      await waitFor(() => expect(lastScope()).toEqual({ type: "rows", rowIndices: [3, 7] }));
    });

    /** @scenario "Select all while filtered selects only the visible rows" */
    it("selects only the shown rows from the header checkbox", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");

      await user.click(screen.getAllByRole("checkbox")[0]!);

      expect(
        Array.from(useEvaluationsV3Store.getState().ui.selectedRows).toSorted((a, b) => a - b),
      ).toEqual([3, 7]);
    });

    /** @scenario "Rerun failed reruns only failed rows" */
    it("reruns the failed rows on the target that failed them", async () => {
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() =>
        expect(lastScope()).toEqual({
          type: "target-rows",
          targetIds: ["target-a"],
          rowIndices: [3, 7],
        }),
      );
      expect(sse.requests).toHaveLength(1);
    });

    /** @scenario "Rerun failed only reruns a row on the targets that failed it" */
    it("sends one run per set of failed rows, so a passing target is not rerun", async () => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() => expect(sse.requests).toHaveLength(2));
      expect(sse.requests.map((request) => request.scope)).toEqual([
        { type: "target-rows", targetIds: ["target-a"], rowIndices: [3, 7] },
        { type: "target-rows", targetIds: ["target-b"], rowIndices: [7] },
      ]);
    });

    /** @scenario "Rerunning the failed rows says how many pass now" */
    it("says how many rerun rows pass once the run is done", async () => {
      const user = userEvent.setup();
      sse.respond = () => [
        STARTED,
        verdictEvent({ row: 3, passed: true }),
        verdictEvent({ row: 7, passed: false }),
        DONE,
      ];
      renderTable();

      await choose(user, "results-view-rerun-failed");

      expect(await screen.findByText("1 of 2 rerun rows now passes")).toBeInTheDocument();
      expect(screen.getByText("1 still fails.")).toBeInTheDocument();
    });

    /** @scenario "A rerun that never started or was stopped reports nothing" */
    it.each([
      ["was stopped", [STARTED, verdictEvent({ row: 3, passed: true }), { type: "stopped" }]],
      ["lost its connection before it was named", [verdictEvent({ row: 3, passed: true })]],
      [
        "hit a run-level error after one row passed",
        [
          STARTED,
          verdictEvent({ row: 3, passed: true }),
          { type: "error", message: "lw.unnamed_failure" },
          DONE,
        ],
      ],
    ])("stays silent when the rerun %s", async (_name, events) => {
      const user = userEvent.setup();
      sse.respond = () => events;
      renderTable();

      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();

      expect(screen.queryByText(/rerun rows? now/)).toBeNull();
    });

    /** @scenario "A rerun that never started or was stopped reports nothing" */
    it("stays silent when the server refuses the run", async () => {
      const user = userEvent.setup();
      sse.respond = () => {
        throw new FetchSSERefusedError({ message: "refused", httpStatus: 401 });
      };
      renderTable();

      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(errors.showErrorToast).toHaveBeenCalled());
      await runEnded();

      expect(screen.queryByText(/rerun rows? now/)).toBeNull();
    });

    /** @scenario "A rerun reports nothing when the board changed while it ran" */
    it.each([
      ["dataset", { activeDatasetId: "other-data" }],
      ["experiment", openedAnother("another-experiment")],
    ])("stays silent when the %s changed while the rerun went", async (_name, change) => {
      const user = userEvent.setup();
      sse.respond = () => {
        useEvaluationsV3Store.setState(change);
        return [STARTED, verdictEvent({ row: 3, passed: true }), DONE];
      };
      renderTable();

      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();

      expect(screen.queryByText(/rerun rows? now/)).toBeNull();
    });

    /** @scenario "A chain of reruns stops when the board changes between two runs" */
    it.each([
      ["experiment", () => useEvaluationsV3Store.setState(openedAnother("another"))],
      ["dataset", () => useEvaluationsV3Store.setState({ activeDatasetId: "other-data" })],
      [
        "target set",
        () =>
          useEvaluationsV3Store.setState((state) => ({
            targets: state.targets.filter((t) => t.id !== "target-b"),
          })),
      ],
      [
        "row count",
        () =>
          useEvaluationsV3Store.setState((state) => {
            const [first, ...rest] = state.datasets;
            const records = { question: first!.inline!.records.question!.slice(0, 5) };
            return { datasets: [{ ...first!, inline: { ...first!.inline!, records } }, ...rest] };
          }),
      ],
    ])("starts no second run once the %s changed during the first", async (_name, change) => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      sse.respond = () => {
        change();
        return [STARTED, verdictEvent({ row: 3, passed: true }), DONE];
      };
      renderTable();

      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();

      expect(sse.requests).toHaveLength(1);
      expect(screen.queryByText(/rerun rows? now/)).toBeNull();
    });

    /** @scenario "A rerun left behind on another experiment holds nothing up" */
    it("reruns on the opened experiment while the first one's rerun still goes", async () => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      let endFirst = (): void => undefined;
      sse.hold = new Promise<void>((resolve) => {
        endFirst = resolve;
      });
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(1));

      act(() => useEvaluationsV3Store.setState(openedAnother("another")));
      sse.hold = undefined;
      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(3));

      // Back on the first experiment, its rerun must not go on to its second run.
      act(() => useEvaluationsV3Store.setState({ experimentId: undefined }));
      await act(async () => endFirst());
      await runEnded();
      expect(sse.requests).toHaveLength(3);
    });

    /** @scenario "A later run of a chain sends what the board holds then" */
    it("sends a target edited during the first run with the second run", async () => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      sse.respond = () => {
        if (sse.requests.length === 1) {
          useEvaluationsV3Store.setState((state) => ({
            targets: state.targets.map((t) =>
              t.id === "target-b" ? { ...t, dbAgentId: "agent-edited" } : t,
            ),
          }));
        }
        return [STARTED, DONE];
      };
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() => expect(sse.requests).toHaveLength(2));
      const second = sse.requests[1];
      expect(second?.targets.find((t) => t.id === "target-b")?.dbAgentId).toBe("agent-edited");
    });

    /** @scenario "A later run of a chain sends what the board holds then" */
    it("sends a dataset cell edited during the first run with the second run", async () => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      sse.respond = () => {
        if (sse.requests.length === 1) {
          useEvaluationsV3Store.setState((state) => {
            const [first, ...rest] = state.datasets;
            const question = [...first!.inline!.records.question!];
            question[7] = "edited mid-run";
            const inline = { ...first!.inline!, records: { question } };
            return { datasets: [{ ...first!, inline }, ...rest] };
          });
        }
        return [STARTED, DONE];
      };
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() => expect(sse.requests).toHaveLength(2));
      expect(sse.requests[1]?.dataset.inline?.records.question?.[7]).toBe("edited mid-run");
    });

    /** @scenario "A chain of reruns stops when the board changes between two runs" */
    it("starts no second run when the first was stopped", async () => {
      seed(resultsWith({ failedOnA: [3, 7], failedOnB: [7] }));
      const user = userEvent.setup();
      sse.respond = () => [STARTED, { type: "stopped" }];
      renderTable();

      await choose(user, "results-view-rerun-failed");
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();

      expect(sse.requests).toHaveLength(1);
    });

    /** @scenario "A rerun counts only the rows that ran" */
    it("leaves a blank row, which the run skips, out of the message", async () => {
      const user = userEvent.setup();
      const blank = dataset();
      blank.inline!.records.question![7] = "";
      useEvaluationsV3Store.setState({ datasets: [blank, dataset("other-data", "z")] });
      sse.respond = () => [STARTED, verdictEvent({ row: 3, passed: true }), DONE];
      renderTable();

      await choose(user, "results-view-rerun-failed");

      expect(await screen.findByText("1 of 1 rerun row now passes")).toBeInTheDocument();
      expect(screen.queryByText(/still fail/)).toBeNull();
    });

    /** @scenario "The results filter sits with the dataset and opens beside its trigger" */
    it("sits in the dataset header with its name and keeps the menu's own trigger id", async () => {
      const user = userEvent.setup();
      renderTable();

      const trigger = screen.getByTestId("results-view-trigger");
      expect(trigger).toHaveTextContent("Filter");
      expect(trigger.closest("th")).toHaveTextContent("Datasets");

      await openControl(user);
      const menu = await screen.findByRole("menu");
      expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    });

    /** @scenario "A filter scrolled out of sight is still named over the targets" */
    it("names the filter over the targets, with a clear button, once its control is out of sight", async () => {
      let report: (ratio: number) => void = () => undefined;
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(onChange: (entries: { intersectionRatio: number }[]) => void) {
            report = (ratio) => onChange([{ intersectionRatio: ratio }]);
          }
          observe() {}
          unobserve() {}
          disconnect() {}
          takeRecords() {
            return [];
          }
        },
      );
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      act(() => report(1));
      expect(screen.queryByTestId("results-view-reminder")).toBeNull();

      act(() => report(0));
      expect(screen.getByTestId("results-view-reminder")).toHaveTextContent(
        "Failed on any target · 2 of 8",
      );

      await user.click(screen.getByTestId("results-view-reminder-clear"));
      expect(shownRowIndices()).toContain(0);
      expect(screen.queryByTestId("results-view-reminder")).toBeNull();
      vi.unstubAllGlobals();
    });

    /** @scenario "Rerun failed under an evaluator filter says it reruns every evaluator" */
    it("labels the rerun as whole rows when an evaluator is chosen", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-evaluator-evaluator-1");

      await openControl(user);
      expect(await screen.findByTestId("results-view-rerun-failed")).toHaveTextContent(
        "all evaluators",
      );
    });

    /** @scenario "Rerun failed for one target uses the target-rows scope" */
    it("reruns one target's failed rows from its header menu", async () => {
      const user = userEvent.setup();
      renderTable();

      const headerButton = document.querySelector(
        '[data-target-id="target-a"] [data-testid="target-header-button"]',
      ) as HTMLElement;
      await user.click(headerButton);
      await user.click(await screen.findByTestId("target-rerun-failed-target-a"));

      await waitFor(() =>
        expect(lastScope()).toEqual({
          type: "target-rows",
          targetIds: ["target-a"],
          rowIndices: [3, 7],
        }),
      );
    });

    /** @scenario "Rerun failed is disabled while a run is going" */
    it("disables rerun failed while a run is going", async () => {
      useEvaluationsV3Store.setState((state) => ({
        results: { ...state.results, status: "running" },
      }));
      const user = userEvent.setup();
      renderTable();

      await openControl(user);

      expect(await screen.findByTestId("results-view-rerun-failed")).toHaveAttribute(
        "data-disabled",
      );
    });

    /** @scenario "Clearing the filter and sort restores dataset order" */
    it("restores every row in dataset order when cleared", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      await user.click(screen.getByTestId("results-view-clear"));

      expect(shownRowIndices().slice(0, ROWS)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(screen.queryByTestId("results-view-clear")).toBeNull();
    });

    /** @scenario "The trigger is labelled and its summary names the target in use" */
    it("labels the trigger and names the target instead of saying Sorted", async () => {
      const user = userEvent.setup();
      renderTable();
      expect(screen.getByTestId("results-view-trigger")).toHaveAttribute(
        "aria-label",
        "Filter and sort results",
      );
      await choose(user, "results-view-target-target-a");

      const summary = screen.getByTestId("results-view-summary");
      expect(summary).toHaveTextContent(/all 8/);
      expect(summary).not.toHaveTextContent("Sorted");
      await choose(user, "results-view-status-failed");
      expect(screen.getByTestId("results-view-summary")).toHaveTextContent(/Failed on .* · 2 of 8/);
    });

    /** @scenario "The menu announces the choice that is on" */
    it("exposes the chosen Show, Target and Sort entries as checked radio items", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      await choose(user, "results-view-target-target-a");
      await choose(user, "results-view-sort-failures-first");
      await openControl(user);

      expect(await screen.findByRole("menuitemradio", { name: "Failed (2)" })).toBeChecked();
      expect(screen.getByRole("menuitemradio", { name: "All rows (8)" })).not.toBeChecked();
      expect(screen.getByRole("menuitemradio", { name: "wf agent (1)" })).toBeChecked();
      expect(screen.getByRole("menuitemradio", { name: "wf agent (2)" })).not.toBeChecked();
      expect(screen.getByRole("menuitemradio", { name: "Failures first" })).toBeChecked();
      expect(screen.getByRole("menuitemradio", { name: "Dataset order" })).not.toBeChecked();
    });

    /** @scenario "The trigger's name includes the active filter" */
    it("names the trigger after the active filter and its count", async () => {
      const user = userEvent.setup();
      renderTable();
      expect(screen.getByRole("button", { name: "Filter and sort results" })).toBeInTheDocument();

      await choose(user, "results-view-status-failed");

      expect(
        screen.getByRole("button", { name: /^Filter and sort results, Failed on .*, 2 of 8$/ }),
      ).toBeInTheDocument();
    });

    /** @scenario "The results menu lists no score sort when evaluators only pass or fail" */
    it("lists no score sort when evaluators only pass or fail", async () => {
      const user = userEvent.setup();
      renderTable();
      await openControl(user);
      expect(await screen.findByTestId("results-view-sort-failures-first")).toBeTruthy();
      expect(screen.queryByTestId("results-view-sort-evaluator-1-desc")).toBeNull();
      expect(screen.queryByTestId("results-view-sort-evaluator-1-asc")).toBeNull();
    });

    /** @scenario "A filter with no matches shows an empty message with a clear action" */
    it("shows an empty message when no row matches", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-target-target-b");
      await choose(user, "results-view-status-failed");

      expect(await screen.findByTestId("results-view-empty")).toHaveTextContent("No failed rows");
      await user.click(within(screen.getByTestId("results-view-empty")).getByRole("button"));
      expect(screen.queryByTestId("results-view-empty")).toBeNull();
      expect(shownRowIndices()).toContain(0);
    });

    /** @scenario "Opening another experiment resets the filter" */
    it("shows every row of another experiment whose dataset has the same id", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() => useEvaluationsV3Store.setState({ experimentId: "another" }));

      expect(shownRowIndices()).toContain(0);
      expect(screen.queryByTestId("results-view-clear")).toBeNull();
    });

    /** @scenario "Switching dataset resets the filter" */
    it("shows every row again after the dataset changes", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() => useEvaluationsV3Store.setState({ activeDatasetId: "other-data" }));

      expect(shownRowIndices()).toContain(0);
      expect(screen.queryByTestId("results-view-clear")).toBeNull();
    });

    /** @scenario "Changing the filter does not change the persisted workbench state" */
    it("leaves the persisted state as it was", async () => {
      const user = userEvent.setup();
      renderTable();
      const before = JSON.stringify(extractPersistedState(useEvaluationsV3Store.getState()));

      await choose(user, "results-view-status-failed");
      await choose(user, "results-view-sort-failures-first");

      expect(JSON.stringify(extractPersistedState(useEvaluationsV3Store.getState()))).toBe(before);
    });
  });

  describe("given a view that changes while rows are selected or a run is going", () => {
    beforeEach(() => seed(resultsWith()));

    /** @scenario "Changing the filter drops hidden rows from the selection" */
    it("keeps only shown rows selected and run after the filter hides the rest", async () => {
      const user = userEvent.setup();
      renderTable();
      act(() => {
        useEvaluationsV3Store.setState((state) => ({
          ui: { ...state.ui, selectedRows: new Set([0, 1, 3]) },
        }));
      });

      await choose(user, "results-view-status-failed");

      expect(Array.from(useEvaluationsV3Store.getState().ui.selectedRows)).toEqual([3]);
      await user.click(await screen.findByTestId("selection-run-btn"));
      await waitFor(() => expect(lastScope()).toEqual({ type: "rows", rowIndices: [3] }));
    });

    /** @scenario "Keyboard navigation moves between visible rows only" */
    it("steps the arrow keys onto the next shown row", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      act(() => {
        useEvaluationsV3Store.setState((state) => ({
          ui: { ...state.ui, selectedCell: { row: 3, columnId: "question" } },
        }));
      });

      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });

      expect(useEvaluationsV3Store.getState().ui.selectedCell?.row).toBe(7);
    });

    /** @scenario "A cell on a row the filter hides is deselected" */
    it("clears a selected or edited cell on a hidden row", async () => {
      const user = userEvent.setup();
      renderTable();
      act(() => {
        useEvaluationsV3Store.setState((state) => ({
          ui: {
            ...state.ui,
            selectedCell: { row: 1, columnId: "question" },
            editingCell: { row: 1, columnId: "question" },
          },
        }));
      });

      await choose(user, "results-view-status-failed");

      expect(useEvaluationsV3Store.getState().ui.selectedCell).toBeUndefined();
      expect(useEvaluationsV3Store.getState().ui.editingCell).toBeUndefined();
    });

    /** @scenario "Picking a target alone counts as an active filter" */
    it("shows the filter and names the target on rerun failed", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-target-target-a");

      expect(screen.getByTestId("results-view-clear")).toBeInTheDocument();
      await openControl(user);
      expect(await screen.findByTestId("results-view-rerun-failed")).toHaveTextContent(
        /Rerun failed on .*\(2\)/,
      );
    });

    /** @scenario "Coming back to a dataset does not restore its old filter" */
    it("shows every row after switching away and back", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() => useEvaluationsV3Store.setState({ activeDatasetId: "other-data" }));
      act(() => useEvaluationsV3Store.setState({ activeDatasetId: "test-data" }));

      expect(shownRowIndices()).toContain(0);
    });

    /** @scenario "Rows hold still during a run and reorder once it ends" */
    it("keeps rows in place while the run clears their cells and releases them when it ends", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      // A rerun clears the cells and marks them running in one update.
      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            executingCells: new Set(["3:target-a", "7:target-a"]),
            evaluatorResults: { ...base.evaluatorResults, "target-a": {} },
          },
        }),
      );
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() =>
        useEvaluationsV3Store.setState((state) => ({
          results: {
            ...state.results,
            evaluatorResults: {
              ...base.evaluatorResults,
              "target-a": { "evaluator-1": verdicts([7]) },
            },
          },
        })),
      );
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() =>
        useEvaluationsV3Store.setState((state) => ({
          results: { ...state.results, executingCells: undefined },
        })),
      );
      expect(shownRowIndices()).toEqual([7]);
    });

    /** @scenario "Rows hold still while a single evaluator is rerun" */
    it("keeps the shown row while one evaluator reruns, which adds no executing cells", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            runningEvaluators: new Set(["3:target-a:evaluator-1"]),
            evaluatorResults: {
              ...base.evaluatorResults,
              "target-a": { "evaluator-1": verdicts([7]).map((v, i) => (i === 3 ? "running" : v)) },
            },
          },
        }),
      );

      expect(shownRowIndices()).toEqual(FAILED_ON_A);
      await openControl(user);
      expect(await screen.findByTestId("results-view-rerun-failed")).toHaveAttribute(
        "data-disabled",
      );
    });

    /** @scenario "The menu counts match the held rows during a run" */
    it("counts the held rows in the menu and shows rerun failed disabled", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            executingCells: new Set(["3:target-a", "7:target-a"]),
            evaluatorResults: { ...base.evaluatorResults, "target-a": {} },
          },
        }),
      );
      await openControl(user);

      expect(await screen.findByTestId("results-view-status-failed")).toHaveTextContent(
        `(${FAILED_ON_A.length})`,
      );
      expect(screen.getByTestId("results-view-rerun-failed")).toHaveAttribute("data-disabled");
    });

    /** @scenario "A view turned on mid-run orders rows from the results at that moment" */
    it("holds the live results of the moment the filter was chosen, not the pre-run ones", async () => {
      const user = userEvent.setup();
      renderTable();
      const base = useEvaluationsV3Store.getState().results;

      // Row 3 is rerunning (cleared) and row 7 still fails; the filter is chosen now.
      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            executingCells: new Set(["3:target-a"]),
            evaluatorResults: {
              ...base.evaluatorResults,
              "target-a": { "evaluator-1": verdicts([7]) },
            },
          },
        }),
      );
      await choose(user, "results-view-status-failed");

      expect(shownRowIndices()).toEqual([7]);
    });

    /** @scenario "An aborted run releases the held rows" */
    it("releases the held rows when a run is aborted with cells still cleared", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            executingCells: new Set(["3:target-a"]),
            evaluatorResults: {},
          },
        }),
      );
      expect(shownRowIndices()).toEqual(FAILED_ON_A);

      act(() =>
        useEvaluationsV3Store.setState((state) => ({
          results: { ...state.results, executingCells: undefined },
        })),
      );
      expect(shownRowIndices()).toEqual([]);
    });

    /** @scenario "A selected row that leaves the filter after a run is no longer selected" */
    it("drops a selected row from the selection when its result changes and it leaves the view", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      act(() => {
        useEvaluationsV3Store.setState((state) => ({
          ui: { ...state.ui, selectedRows: new Set([3]) },
        }));
      });
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            evaluatorResults: {
              ...base.evaluatorResults,
              "target-a": { "evaluator-1": verdicts([7]) },
            },
          },
        }),
      );

      expect(Array.from(useEvaluationsV3Store.getState().ui.selectedRows)).toEqual([]);
    });

    /** @scenario "The results filter stays usable during a full run" */
    it("keeps the control enabled while a full run has cleared every result", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: {
            ...base,
            targetOutputs: {},
            errors: {},
            evaluatorResults: {},
            executingCells: new Set(["0:target-a"]),
          },
        }),
      );

      expect(screen.getByTestId("results-view-trigger")).not.toBeDisabled();
    });
  });

  describe("given a view on while the results are cleared", () => {
    beforeEach(() => seed(resultsWith()));

    /** @scenario "The view can still be cleared after the results are cleared" */
    it("keeps a clear button beside the disabled trigger", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-status-failed");
      const base = useEvaluationsV3Store.getState().results;

      act(() =>
        useEvaluationsV3Store.setState({
          results: { ...base, targetOutputs: {}, errors: {}, evaluatorResults: {} },
        }),
      );

      expect(screen.getByTestId("results-view-trigger")).toBeDisabled();
      await user.click(screen.getByTestId("results-view-clear"));
      expect(screen.queryByTestId("results-view-clear")).toBeNull();
    });
  });

  describe("given two targets that share a name and a score only target B has", () => {
    beforeEach(() => {
      const base = resultsWith();
      seed({
        ...base,
        evaluatorResults: {
          ...base.evaluatorResults,
          "target-b": {
            "evaluator-1": Array.from({ length: ROWS }, (_, i) => ({
              status: "processed",
              passed: true,
              score: i / 10,
            })),
          },
        },
      });
    });

    /** @scenario "Duplicate target names are numbered like the target headers" */
    it("lists the targets with the same numbering as their headers", async () => {
      const user = userEvent.setup();
      renderTable();

      await openControl(user);

      expect(await screen.findByTestId("results-view-target-target-a")).toHaveTextContent(
        "wf agent (1)",
      );
      expect(screen.getByTestId("results-view-target-target-b")).toHaveTextContent("wf agent (2)");
    });

    /** @scenario "A score sort ends when the chosen target has no scores for it" */
    it("goes back to dataset order when the target picked has no score to sort by", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-sort-evaluator-1-desc");
      expect(shownRowIndices().slice(0, 3)).toEqual([7, 6, 5]);

      await choose(user, "results-view-target-target-a");

      expect(shownRowIndices().slice(0, ROWS)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(screen.getByTestId("results-view-summary")).not.toHaveTextContent(/sorted/i);
    });
  });

  describe("given many failed rows", () => {
    const MANY = 26;
    const bigSeed = ({
      failedCount,
      targetsFailing = 1,
    }: {
      failedCount: number;
      targetsFailing?: number;
    }) => {
      const col = [{ id: "question", name: "question", type: "string" as const }];
      const big: DatasetReference = {
        id: "test-data",
        name: "test-data",
        type: "inline",
        columns: col,
        inline: {
          columns: col,
          records: { question: Array.from({ length: MANY }, (_, i) => `q${i}`) },
        },
      };
      const failing = new Set(Array.from({ length: failedCount }, (_, i) => i));
      const column = (hasFailures: boolean) =>
        Array.from({ length: MANY }, (_, i) => ({
          status: "processed",
          passed: !(hasFailures && failing.has(i)),
        }));
      useEvaluationsV3Store.setState({
        targets: [target("target-a"), target("target-b")],
        datasets: [big],
        activeDatasetId: "test-data",
        evaluators: [evaluator()],
        results: {
          status: "idle",
          targetOutputs: {
            "target-a": Array.from({ length: MANY }, () => "out"),
            "target-b": Array.from({ length: MANY }, () => "out"),
          },
          targetMetadata: {},
          errors: {},
          evaluatorResults: {
            "target-a": { "evaluator-1": column(true) },
            "target-b": { "evaluator-1": column(targetsFailing > 1) },
          },
        },
      });
    };

    /** @scenario "A large rerun asks before anything is sent" */
    it("asks first when the rerun would run more than 25 cells, and sends nothing yet", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      expect(await screen.findByText("Rerun 26 failed rows?")).toBeInTheDocument();
      expect(
        screen.getByText(
          "This reruns 26 results with all their evaluators, which may add to your model costs.",
        ),
      ).toBeInTheDocument();
      expect(sse.requests).toHaveLength(0);

      await user.click(screen.getByRole("button", { name: "Rerun" }));
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      expect(sse.requests[0]?.scope).toEqual({
        type: "target-rows",
        targetIds: ["target-a"],
        rowIndices: Array.from({ length: 26 }, (_, i) => i),
      });
      await waitFor(() => expect(screen.queryByText("Rerun 26 failed rows?")).toBeNull());
    });

    /** @scenario "A rerun of 25 cells or fewer runs at once" */
    it("runs at once at exactly 25 cells", async () => {
      bigSeed({ failedCount: 25 });
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() => expect(sse.requests).toHaveLength(1));
      expect(screen.queryByText(/failed rows\?/)).toBeNull();
    });

    /** @scenario "The dialog counts the cells the run would make" */
    it("counts cells over every target that failed, rows once", async () => {
      bigSeed({ failedCount: 14, targetsFailing: 2 });
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      expect(await screen.findByText("Rerun 14 failed rows?")).toBeInTheDocument();
      expect(
        screen.getByText(
          "This reruns 28 results with all their evaluators, which may add to your model costs.",
        ),
      ).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Rerun" }));
      await waitFor(() => expect(sse.requests).toHaveLength(1));
      const scope = sse.requests[0]?.scope as { targetIds: string[]; rowIndices: number[] };
      expect(scope.targetIds.length * scope.rowIndices.length).toBe(28);
    });

    /** @scenario "Cancelling a large rerun sends nothing" */
    it.each(["button", "escape"])("sends nothing when it is cancelled with %s", async (how) => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      if (how === "button") await user.click(screen.getByRole("button", { name: "Cancel" }));
      else await user.keyboard("{Escape}");

      await waitFor(() => expect(screen.queryByText("Rerun 26 failed rows?")).toBeNull());
      expect(sse.requests).toHaveLength(0);
    });

    /** @scenario "A large rerun is not run from a stale plan" */
    it("does not run the old plan when the failed rows changed while it was open", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      act(() =>
        useEvaluationsV3Store.setState((state) => ({
          results: {
            ...state.results,
            evaluatorResults: {
              ...state.results.evaluatorResults,
              "target-a": {
                "evaluator-1": Array.from({ length: MANY }, () => ({
                  status: "processed",
                  passed: true,
                })),
              },
            },
          },
        })),
      );
      await user.click(screen.getByRole("button", { name: "Rerun" }));

      expect(await screen.findByText("Nothing left to rerun")).toBeInTheDocument();
      expect(screen.queryByText("Rerun 26 failed rows?")).toBeNull();
      expect(sse.requests).toHaveLength(0);
    });

    /** @scenario "A switch of dataset closes the question" */
    it("closes the dialog when the dataset changes", async () => {
      bigSeed({ failedCount: 26 });
      useEvaluationsV3Store.setState((state) => ({
        datasets: [...state.datasets, { ...state.datasets[0]!, id: "other-data" }],
      }));
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      act(() => useEvaluationsV3Store.setState({ activeDatasetId: "other-data" }));

      await waitFor(() => expect(screen.queryByText("Rerun 26 failed rows?")).toBeNull());
      expect(sse.requests).toHaveLength(0);
    });

    /** @scenario "A large rerun is not run from a stale plan" */
    it("does not run the old plan when a row was added while it was open", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      act(() =>
        useEvaluationsV3Store.setState((state) => {
          const [first, ...rest] = state.datasets;
          const question = [...first!.inline!.records.question!, "a new row"];
          return {
            datasets: [
              { ...first!, inline: { ...first!.inline!, records: { question } } },
              ...rest,
            ],
          };
        }),
      );
      await user.click(screen.getByRole("button", { name: "Rerun" }));

      expect(await screen.findByText("Rerun 26 failed rows?")).toBeInTheDocument();
      expect(sse.requests).toHaveLength(0);
    });

    /** @scenario "Focus goes back to the control that opened the question" */
    it("returns focus to the filter control when it opened the question", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      await user.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId("results-view-trigger")),
      );
    });

    /** @scenario "Focus goes back to the control that opened the question" */
    it("returns focus to the target header button when its menu opened the question", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      const headerButton = document.querySelector(
        '[data-target-id="target-a"] [data-testid="target-header-button"]',
      ) as HTMLElement;
      await user.click(headerButton);
      await user.click(await screen.findByTestId("target-rerun-failed-target-a"));
      await screen.findByText("Rerun 26 failed rows?");

      await user.click(screen.getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(document.activeElement).toBe(headerButton));
    });

    /** @scenario "A large rerun reports for the evaluator that was picked" */
    it("reports the outcome for the picked evaluator after a confirmed large rerun", async () => {
      bigSeed({ failedCount: 26 });
      useEvaluationsV3Store.setState((state) => ({
        evaluators: [...state.evaluators, { ...state.evaluators[0]!, id: "evaluator-2" }],
        results: {
          ...state.results,
          evaluatorResults: {
            ...state.results.evaluatorResults,
            "target-a": {
              ...state.results.evaluatorResults["target-a"],
              "evaluator-2": Array.from({ length: MANY }, () => ({
                status: "processed",
                passed: false,
              })),
            },
          },
        },
      }));
      sse.respond = () => [
        STARTED,
        ...Array.from({ length: MANY }, (_, row) => verdictEvent({ row, passed: true })),
        DONE,
      ];
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-evaluator-evaluator-1");
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      await user.click(screen.getByRole("button", { name: "Rerun" }));

      expect(await screen.findByText("26 of 26 rerun rows now pass")).toBeInTheDocument();
    });

    /** @scenario "A large rerun is not run from a stale plan" */
    it("does not run the old plan when only some of its rows were fixed meanwhile", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      act(() =>
        useEvaluationsV3Store.setState((state) => ({
          results: {
            ...state.results,
            evaluatorResults: {
              ...state.results.evaluatorResults,
              "target-a": {
                "evaluator-1": Array.from({ length: MANY }, (_, i) => ({
                  status: "processed",
                  passed: i < 5,
                })),
              },
            },
          },
        })),
      );
      await user.click(screen.getByRole("button", { name: "Rerun" }));

      expect(await screen.findByText("Rerun 21 failed rows?")).toBeInTheDocument();
      expect(
        screen.getByText(
          "This reruns 21 results with all their evaluators, which may add to your model costs.",
        ),
      ).toBeInTheDocument();
      expect(sse.requests).toHaveLength(0);
      await user.click(screen.getByRole("button", { name: "Rerun" }));
      await waitFor(() => expect(sse.requests).toHaveLength(1));
    });

    /** @scenario "Confirming twice starts one rerun" */
    it("starts one rerun when Rerun is confirmed twice in one task", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      const confirm = await screen.findByRole("button", { name: "Rerun" });

      act(() => {
        confirm.click();
        confirm.click();
      });

      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();
      expect(sse.requests).toHaveLength(1);
    });

    /** @scenario "Confirming twice starts one rerun" */
    it("starts one rerun when a small rerun is clicked twice in one task", async () => {
      bigSeed({ failedCount: 10 });
      const user = userEvent.setup();
      renderTable();
      await openControl(user);
      const item = await screen.findByTestId("results-view-rerun-failed");

      act(() => {
        item.click();
        item.click();
      });

      await waitFor(() => expect(sse.requests).toHaveLength(1));
      await runEnded();
      expect(sse.requests).toHaveLength(1);
    });

    /** The view and the run it starts, without the table, which redraws between two clicks. */
    const renderView = () =>
      renderHook(() => {
        const { execute, status } = useExecuteEvaluation();
        const { targets, evaluators, results, activeDatasetId } = useEvaluationsV3Store();
        return useResultsView({
          targets,
          evaluators,
          results,
          rowCount: MANY,
          displayRowCount: MANY + 1,
          activeDatasetId,
          execute,
          isExecutionRunning: status === "running",
        });
      });

    /** target-b fails rows that target-a passes, so the rerun is two runs and one waits. */
    const seedTwoRuns = ({ failedCount }: { failedCount: number }) => {
      bigSeed({ failedCount });
      const { results } = useEvaluationsV3Store.getState();
      const ofTargetB = Array.from({ length: MANY }, (_, i) => ({
        status: "processed",
        passed: i < MANY - failedCount,
      }));
      useEvaluationsV3Store.setState({
        results: {
          ...results,
          evaluatorResults: {
            ...results.evaluatorResults,
            "target-b": { "evaluator-1": ofTargetB },
          },
        },
      });
    };

    /** @scenario "Confirming twice starts one rerun" */
    it("runs each part once when the same confirm is called twice before a redraw", async () => {
      seedTwoRuns({ failedCount: 13 });
      const { result } = renderView();
      act(() => result.current.rerunFailed({}));
      const { confirmRerun } = result.current;

      act(() => {
        confirmRerun();
        confirmRerun();
      });

      await waitFor(() => expect(sse.requests).toHaveLength(2));
      await runEnded();
      expect(sse.requests).toHaveLength(2);
      // The first run has already cleared its cells, which must not read as a changed plan.
      expect(result.current.pendingRerun).toBeUndefined();
    });

    /** @scenario "Confirming twice starts one rerun" */
    it("runs each part once when a small rerun is asked for twice before a redraw", async () => {
      seedTwoRuns({ failedCount: 5 });
      const { result } = renderView();
      const { rerunFailed } = result.current;

      act(() => {
        rerunFailed({});
        rerunFailed({});
      });

      await waitFor(() => expect(sse.requests).toHaveLength(2));
      await runEnded();
      expect(sse.requests).toHaveLength(2);
    });

    /** @scenario "A switch of experiment closes the question" */
    it("closes the dialog when the experiment changes", async () => {
      bigSeed({ failedCount: 26 });
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");
      await screen.findByText("Rerun 26 failed rows?");

      act(() => useEvaluationsV3Store.setState({ experimentId: "another" }));

      await waitFor(() => expect(screen.queryByText("Rerun 26 failed rows?")).toBeNull());
      expect(sse.requests).toHaveLength(0);
    });
  });

  describe("given a run with no failures", () => {
    beforeEach(() => seed(resultsWith({ failedOnA: [] })));

    /** @scenario "Rerun failed is hidden when no row failed" */
    it("does not offer rerun failed", async () => {
      const user = userEvent.setup();
      renderTable();

      await openControl(user);

      await screen.findByTestId("results-view-status-all");
      expect(screen.queryByTestId("results-view-rerun-failed")).toBeNull();
    });
  });

  describe("given a workbench that was never run", () => {
    beforeEach(() => seed());

    /** @scenario "The results filter is disabled before any run" */
    it("disables the results filter", () => {
      renderTable();

      expect(screen.getByTestId("results-view-trigger")).toBeDisabled();
    });
  });
});
