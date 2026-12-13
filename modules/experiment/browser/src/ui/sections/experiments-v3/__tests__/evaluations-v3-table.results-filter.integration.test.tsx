/**
 * The results filter, sort and rerun-failed on the workbench table.
 * @vitest-environment jsdom
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { extractPersistedState } from "@langwatch/experiment-contract";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEvaluationsV3Store } from "../../../../behavior/experiments-v3/use-evaluations-v3-store.ts";
import type {
  DatasetReference,
  EvaluationResults,
  EvaluatorConfig,
  TargetConfig,
} from "../../../../model/experiments-v3/types.ts";
import { EvaluationsV3Table } from "../evaluations-v3-table.tsx";

const run = vi.hoisted(() => ({ execute: vi.fn(), isRunning: false }));
const toast = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("@langwatch/design-system/toaster", () => ({ toaster: toast }));

vi.mock("../../../../behavior/experiments-v3/use-workbench-run-handlers.ts", () => ({
  useWorkbenchRunHandlers: () => ({
    execute: run.execute,
    isAborting: false,
    handleRunTarget: vi.fn(),
    handleRunRow: vi.fn(),
    handleRunCell: vi.fn(),
    handleRerunEvaluator: vi.fn(),
    handleRunEvaluatorOnAllRows: vi.fn(),
    hasAnyTargetOutputs: () => true,
    handleStopExecution: vi.fn(),
    isExecutionRunning: run.isRunning,
  }),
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

vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    useUtils: () => ({
      agents: { getById: { fetch: vi.fn() } },
      prompts: { getByIdOrHandle: { fetch: vi.fn().mockResolvedValue(null) } },
      evaluators: { getById: { fetch: vi.fn().mockResolvedValue(null) } },
    }),
    agents: {
      getAll: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
    },
  },
}));
vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: {
    useUtils: () => ({
      agents: { getById: { fetch: vi.fn() } },
      prompts: { getByIdOrHandle: { fetch: vi.fn().mockResolvedValue(null) } },
      evaluators: { getById: { fetch: vi.fn().mockResolvedValue(null) } },
    }),
    datasetRecord: {
      getAll: { useQuery: () => ({ data: null, isLoading: false }) },
      update: { useMutation: () => ({ mutate: vi.fn() }) },
      deleteMany: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

vi.mock("@langwatch/evaluator-client", () => ({
  evaluatorClient: {
    useUtils: () => ({
      agents: { getById: { fetch: vi.fn() } },
      prompts: { getByIdOrHandle: { fetch: vi.fn().mockResolvedValue(null) } },
      evaluators: { getById: { fetch: vi.fn().mockResolvedValue(null) } },
    }),
    evaluators: {
      getAll: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

vi.mock("@langwatch/prompt-client", () => ({
  PromptEditorDrawerToken: { id: "promptEditor" },
  promptClient: {
    useUtils: () => ({
      agents: { getById: { fetch: vi.fn() } },
      prompts: { getByIdOrHandle: { fetch: vi.fn().mockResolvedValue(null) } },
      evaluators: { getById: { fetch: vi.fn().mockResolvedValue(null) } },
    }),
    prompts: {
      getAllPromptsForProject: {
        useQuery: () => ({ data: [], isLoading: false }),
      },
    },
  },
}));

vi.mock("../../../../behavior/experiments-v3/lent-dataset-capabilities.tsx", () => ({
  AddOrEditDatasetDrawer: () => null,
  DatasetRecordSync: () => null,
}));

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

const renderTable = () => renderWithDesignSystem(<EvaluationsV3Table disableVirtualization />);

describe("Workbench results filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    run.isRunning = false;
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

      expect(run.execute).toHaveBeenCalledWith({ type: "rows", rowIndices: [3, 7] });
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
    it("reruns the failed rows across every target", async () => {
      const user = userEvent.setup();
      renderTable();

      await choose(user, "results-view-rerun-failed");

      expect(run.execute).toHaveBeenCalledWith({ type: "rows", rowIndices: [3, 7] });
    });

    /** @scenario "Rerunning the failed rows says how many pass now" */
    it("says how many rerun rows pass once the run ends", async () => {
      const user = userEvent.setup();
      run.execute.mockImplementationOnce(async () => {
        useEvaluationsV3Store.setState({ results: resultsWith({ failedOnA: [7] }) });
      });
      renderTable();

      await choose(user, "results-view-rerun-failed");

      await waitFor(() =>
        expect(toast.create).toHaveBeenCalledWith({
          title: "1 of 2 rerun rows now passes",
          description: "1 still fails.",
          type: "success",
        }),
      );
    });

    /** @scenario "A rerun that never started or was stopped reports nothing" */
    it("stays silent when the run was refused or stopped", async () => {
      const user = userEvent.setup();
      renderTable();
      await choose(user, "results-view-rerun-failed");

      run.execute.mockImplementationOnce(async () => {
        useEvaluationsV3Store.setState({
          results: { ...resultsWith({ failedOnA: [7] }), status: "stopped" },
        });
      });
      await choose(user, "results-view-rerun-failed");

      expect(run.execute).toHaveBeenCalledTimes(2);
      expect(toast.create).not.toHaveBeenCalled();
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

      expect(run.execute).toHaveBeenCalledWith({
        type: "target-rows",
        targetIds: ["target-a"],
        rowIndices: [3, 7],
      });
    });

    /** @scenario "Rerun failed is disabled while a run is going" */
    it("disables rerun failed while a run is going", async () => {
      run.isRunning = true;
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
      expect(run.execute).toHaveBeenCalledWith({ type: "rows", rowIndices: [3] });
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
