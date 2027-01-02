/**
 * @vitest-environment jsdom
 *
 * The Dataset tab of Test it over API fixtures: the project's datasets from the dataset client,
 * and the procedure that runs a draft on one, which keeps what it was sent.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { renderWithMonitorHost } from "../../../testing.tsx";
import { BacktestPane } from "../backtest-pane.tsx";

const store = vi.hoisted(() => ({
  datasets: [] as { id: string; name: string; columnTypes: { name: string; type: string }[] }[],
  sent: [] as Record<string, unknown>[],
  refusal: undefined as string | undefined,
  result: undefined as unknown,
}));

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: createApiFixture(
    {
      dataset: createApiFixture(
        {
          getAll: {
            useQuery: () => ({
              data: store.datasets,
              isLoading: false,
              isError: false,
              refetch: () => Promise.resolve(),
            }),
          },
        } as never,
        "datasetClient.dataset",
      ),
    } as never,
    "datasetClient",
  ),
}));

vi.mock("../../../behavior/monitor-api.ts", () => ({
  monitorApi: createApiFixture<MonitorApiMap>(
    {
      evaluations: createApiFixture(
        {
          backtestOnlineEvaluation: {
            useMutation: () => ({
              mutateAsync: async (input: Record<string, unknown>) => {
                store.sent.push(input);
                if (store.refusal !== undefined) throw new Error(store.refusal);
                return store.result;
              },
            }),
          },
        } as never,
        "monitorApi.evaluations",
      ),
    } as never,
    "monitorApi",
  ),
}));

const DRAFT = {
  statement: "SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces",
  write: {
    type: "evaluator" as const,
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Was a refund given? {{input}} {{output}}" },
    engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const },
  },
  level: "trace" as const,
};

const REFUND_QA = {
  id: "dataset_1",
  name: "Refund QA",
  columnTypes: ["input", "output", "label"].map((name) => ({ name, type: "string" })),
};

function rowOf(rowId: string, input: string, verdict: Record<string, unknown>) {
  return {
    rowId,
    variables: { input, output: "Done." },
    status: "processed",
    passed: null,
    score: null,
    label: null,
    details: null,
    costUsd: 0.001,
    expected: null,
    agrees: null,
    ...verdict,
  };
}

beforeEach(() => {
  store.datasets = [REFUND_QA];
  store.sent = [];
  store.refusal = undefined;
  store.result = {
    rows: [
      rowOf("row_1", "Torn jacket, refund 129", { passed: true, expected: "yes", agrees: true }),
      rowOf("row_2", "Gift return, refund 60", { passed: true, expected: "no", agrees: false }),
    ],
    rowCount: 60,
    agreement: { matched: 1, compared: 2 },
    totalCostUsd: 0.002,
    hasLateCosts: false,
  };
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function renderPane() {
  return renderWithMonitorHost(
    <BacktestPane
      projectId="project_1"
      draft={DRAFT as never}
      variables={["input", "output"]}
      blockedReason={undefined}
      canViewCost
    />,
  );
}

async function pickDataset() {
  await user().selectOptions(await screen.findByTestId("backtest-dataset"), "dataset_1");
}

describe("given the Dataset tab", () => {
  /** @scenario "Test it on a dataset runs the unsaved judge and counts how often it agrees" */
  it("runs the draft on the dataset with each variable's column and shows the agreement", async () => {
    renderPane();
    await pickDataset();

    expect(screen.getByTestId("backtest-column-input")).toHaveValue("input");
    expect(screen.getByTestId("backtest-column-output")).toHaveValue("output");
    await user().selectOptions(screen.getByTestId("backtest-expected"), "label");
    await user().click(screen.getByTestId("run-backtest"));

    await waitFor(() => expect(store.sent).toHaveLength(1));
    expect(store.sent[0]).toMatchObject({
      projectId: "project_1",
      datasetId: "dataset_1",
      columns: { input: "input", output: "output" },
      expectedColumn: "label",
      draft: { evaluatorType: "langevals/llm_boolean", query: DRAFT.statement },
    });
    const missed = await screen.findByTestId("backtest-row-row_2");
    expect(missed).toHaveTextContent("Gift return, refund 60");
    expect(missed).toHaveTextContent("expected no");
    expect(within(missed).getByTestId("backtest-verdict")).toHaveTextContent("pass");
    expect(screen.getByTestId("backtest-agreement")).toHaveTextContent("Matches label: 1 of 2");
    expect(screen.getByTestId("backtest-notes")).toHaveTextContent(
      "Ran on the first 2 of 60 rows.",
    );
  });

  /** @scenario "A variable's column can be cleared" */
  it("keeps a cleared column cleared and asks for it", async () => {
    renderPane();
    await pickDataset();
    await user().selectOptions(screen.getByTestId("backtest-column-input"), "");

    expect(screen.getByTestId("backtest-column-input")).toHaveValue("");
    expect(screen.getByTestId("backtest-column-output")).toHaveValue("output");
    expect(screen.getByTestId("backtest-waiting")).toHaveTextContent(
      "Point {{input}} at a column.",
    );
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
  });

  /** @scenario "A long dataset or column name is cut with an ellipsis" */
  it("ends a long name in an ellipsis in both pickers", async () => {
    renderPane();
    await pickDataset();
    for (const picker of ["backtest-dataset", "backtest-expected"]) {
      expect(getComputedStyle(screen.getByTestId(picker)).textOverflow).toBe("ellipsis");
    }
  });

  /** @scenario "A run on a dataset says why it failed and offers Retry" */
  it("names a dataset that was not found and runs again on Retry", async () => {
    store.refusal = "online_evaluation_backtest_dataset_not_found";
    renderPane();
    await pickDataset();
    await user().click(screen.getByTestId("run-backtest"));

    const failed = await screen.findByTestId("backtest-failed");
    expect(failed).toHaveTextContent("The dataset was not found.");
    await user().click(within(failed).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(store.sent).toHaveLength(2));
  });

  /** @scenario "The Dataset tab says when the project has no datasets" */
  it("points to the Datasets page when the project has none", async () => {
    store.datasets = [];
    renderPane();

    expect(screen.getByTestId("backtest-no-datasets")).toHaveTextContent(
      "Create one on the Datasets page",
    );
  });
});
