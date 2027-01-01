/**
 * @vitest-environment jsdom
 *
 * The Backtest tab of Test it over API fixtures: the project's datasets from the dataset client,
 * and both backtest procedures, which keep what they were sent.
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
  listed: [] as Record<string, unknown>[],
  cutToDays: null as number | null,
  hasMore: false,
  checkedMatches: undefined as number | undefined,
  traceSent: [] as { traceIds: string[] }[],
  traceRefusal: undefined as string | undefined,
  /** The traces whose request fails while the others answer. */
  failing: [] as string[],
  /** Holds each request until its first trace is released. */
  held: undefined as Map<string, () => void> | undefined,
  /** What each judged trace costs, or null when that is not known. */
  traceCostUsd: 0.001 as number | null,
  traceRows: [] as { traceId: string; agrees: boolean | null }[],
}));

/** The rows a request names, their agreement counted over them alone. */
async function answerTraces(input: { traceIds: string[] }) {
  store.traceSent.push(input);
  const { held } = store;
  if (held) await new Promise<void>((resolve) => held.set(input.traceIds[0] ?? "", resolve));
  if (store.traceRefusal !== undefined) throw new Error(store.traceRefusal);
  if (input.traceIds.some((traceId) => store.failing.includes(traceId))) throw new Error("boom");
  const rows = store.traceRows.filter(({ traceId }) => input.traceIds.includes(traceId));
  const compared = rows.filter(({ agrees }) => agrees !== null);
  return {
    window: { from: "2026-11-22T12:00:00Z", to: "2026-12-22T12:00:00Z" },
    rows,
    hasMore: false,
    agreement: {
      matched: compared.filter(({ agrees }) => agrees).length,
      compared: compared.length,
    },
    totalCostUsd: store.traceCostUsd === null ? null : store.traceCostUsd * rows.length,
    hasLateCosts: false,
  };
}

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
          backtestOnlineEvaluationOnTraces: {
            useMutation: () => ({ mutateAsync: answerTraces }),
          },
        } as never,
        "monitorApi.evaluations",
      ),
      useUtils: () => ({
        evaluations: {
          previewOnlineEvaluationTest: {
            fetch: async (input: Record<string, unknown>) => {
              store.listed.push(input);
              return {
                traces: store.traceRows.map(({ traceId }) => ({ traceId, variables: {} })),
                hasMore: store.hasMore,
                cutToDays: store.cutToDays,
                checkedMatches: store.checkedMatches,
              };
            },
          },
        },
      }),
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

function traceRowOf(traceId: string, input: string, verdict: Record<string, unknown>) {
  return {
    traceId,
    variables: { input, output: "Done." },
    status: "processed",
    passed: null,
    score: null,
    label: null,
    details: null,
    costUsd: 0.001,
    previous: null,
    agrees: null,
    ...verdict,
  };
}

const STORED_FAIL = { status: "processed", passed: false, score: null, label: null };

beforeEach(() => {
  store.traceSent = [];
  store.traceCostUsd = 0.001;
  store.traceRefusal = undefined;
  store.failing = [];
  store.held = undefined;
  store.listed = [];
  store.cutToDays = null;
  store.hasMore = false;
  store.checkedMatches = undefined;
  store.traceRows = [
    traceRowOf("trace_1", "Torn jacket, refund 129", { passed: true }),
    traceRowOf("trace_2", "Where is my order?", { passed: false }),
    traceRowOf("trace_3", "Gift return", { passed: true }),
  ];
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

function renderPane({ monitorId }: { monitorId?: string } = {}) {
  return renderWithMonitorHost(
    <BacktestPane
      projectId="project_1"
      draft={DRAFT as never}
      variables={["input", "output"]}
      blockedReason={undefined}
      canViewCost
      monitorId={monitorId}
      estimate={{ costPerCallUsd: 0.002 }}
    />,
  );
}

async function pickRange(name: string) {
  await user().click(screen.getByTestId("test-range"));
  await user().click(await screen.findByText(name));
}

async function pickDataset() {
  await user().click(screen.getByText("Dataset"));
  await user().selectOptions(await screen.findByTestId("backtest-dataset"), "dataset_1");
}

describe("given the Backtest tab", () => {
  /** @scenario "Backtest runs the unsaved judge on a dataset and counts how often it agrees" */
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

  /** @scenario "A backtest says a cost is not known when the judge's provider bills it" */
  it("says the cost is not known under each source's rows", async () => {
    store.traceCostUsd = null;
    store.result = { ...(store.result as object), totalCostUsd: null };
    renderPane();
    await user().click(screen.getByTestId("run-backtest"));
    await screen.findByTestId("backtest-row-trace_2");
    await waitFor(() =>
      expect(screen.getByTestId("backtest-notes")).toHaveTextContent("Cost not known."),
    );

    await pickDataset();
    await user().click(screen.getByTestId("run-backtest"));
    await screen.findByTestId("backtest-row-row_2");
    expect(screen.getByTestId("backtest-notes")).toHaveTextContent("Cost not known.");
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

  /** @scenario "A long dataset or column name in Backtest is cut with an ellipsis" */
  it("ends a long name in an ellipsis in both pickers", async () => {
    renderPane();
    await pickDataset();
    for (const picker of ["backtest-dataset", "backtest-expected"]) {
      expect(getComputedStyle(screen.getByTestId(picker)).textOverflow).toBe("ellipsis");
    }
  });

  /** @scenario "Switching the backtest's source keeps the other source's run and picks" */
  it("keeps each source's run and picks across a switch", async () => {
    renderPane();
    await user().click(screen.getByTestId("run-backtest"));
    await screen.findByTestId("backtest-row-trace_2");
    await pickDataset();
    await user().selectOptions(screen.getByTestId("backtest-expected"), "label");

    await user().click(screen.getByText("Past traces"));
    expect(screen.getByTestId("backtest-row-trace_2")).toBeInTheDocument();
    expect(store.listed).toHaveLength(1);
    await user().click(screen.getByText("Dataset"));
    expect(screen.getByTestId("backtest-dataset")).toHaveValue("dataset_1");
    expect(screen.getByTestId("backtest-expected")).toHaveValue("label");
  });

  /** @scenario "Backtest says why a run failed and offers Retry" */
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

  /** @scenario "Backtest says when the project has no datasets" */
  it("points to the Datasets page when the project has none", async () => {
    store.datasets = [];
    renderPane();
    await user().click(screen.getByText("Dataset"));

    expect(screen.getByTestId("backtest-no-datasets")).toHaveTextContent(
      "Create one on the Datasets page",
    );
  });
});

describe("given the Backtest tab on past traces", () => {
  /** @scenario "Backtest runs the unsaved judge on past traces by default and tallies the verdicts" */
  it("sends the draft over the picked window and tallies the verdicts", async () => {
    renderPane();

    expect(screen.queryByTestId("backtest-dataset")).not.toBeInTheDocument();
    await pickRange("Last 30 days");
    await user().click(screen.getByTestId("run-backtest"));

    await waitFor(() => expect(store.traceSent).toHaveLength(3));
    expect(store.listed).toEqual([
      expect.objectContaining({ query: DRAFT.statement, window: { days: 30 }, limit: 20 }),
    ]);
    expect(store.traceSent[0]).toMatchObject({
      projectId: "project_1",
      window: { days: 30 },
      traceIds: ["trace_1"],
      monitorId: null,
      draft: { evaluatorType: "langevals/llm_boolean", query: DRAFT.statement },
    });
    const row = await screen.findByTestId("backtest-row-trace_2");
    expect(await within(row).findByTestId("backtest-verdict")).toHaveTextContent("fail");
    await waitFor(() =>
      expect(screen.getByTestId("backtest-waiting")).toHaveTextContent("pass 2, fail 1"),
    );
  });

  /** @scenario "Backtest on past traces takes a range and a count, as Your traces does" */
  it("runs as many traces as picked and says what they are expected to cost", async () => {
    renderPane();
    expect(screen.getByTestId("test-count")).toHaveValue("20");
    expect(screen.getByTestId("backtest-waiting")).toHaveTextContent("Costs about $0.04 to run.");
    await user().selectOptions(screen.getByTestId("test-count"), "50");
    expect(screen.getByTestId("backtest-waiting")).toHaveTextContent("Costs about $0.10 to run.");
    store.hasMore = true;
    store.cutToDays = 14;
    await user().click(screen.getByTestId("run-backtest"));

    await waitFor(() => expect(store.listed.at(-1)).toMatchObject({ limit: 50 }));
    const notes = await screen.findByTestId("backtest-notes");
    await waitFor(() => expect(notes).toHaveTextContent("Ran on the latest 3 traces"));
    expect(notes).toHaveTextContent("This project keeps traces for 14 days");
  });

  /** @scenario "Test it says how many matches its conditions were checked on when it lists too few" */
  it("says how many matches were checked when none of them met the conditions", async () => {
    store.traceRows = [];
    store.hasMore = true;
    store.checkedMatches = 200;
    renderPane();
    await user().click(screen.getByTestId("run-backtest"));
    expect(await screen.findByTestId("backtest-empty")).toHaveTextContent(
      "0 of the first 200 match.",
    );
  });

  /** @scenario "Backtest on past traces shows each verdict as it comes and counts what did not run" */
  it("lists every trace before its verdict, then says which one did not run", async () => {
    store.failing = ["trace_3"];
    store.held = new Map();
    renderPane();
    await user().click(screen.getByTestId("run-backtest"));
    await waitFor(() => expect(store.held?.size).toBe(3));

    const rowOfTrace = (traceId: string) => within(screen.getByTestId(`backtest-row-${traceId}`));
    for (const { traceId } of store.traceRows) {
      expect(rowOfTrace(traceId).getByTestId(`backtest-judging-${traceId}`)).toBeInTheDocument();
    }
    store.held.get("trace_2")?.();
    expect(await rowOfTrace("trace_2").findByTestId("backtest-verdict")).toHaveTextContent("fail");
    expect(rowOfTrace("trace_1").queryByTestId("backtest-verdict")).not.toBeInTheDocument();
    expect(screen.getByTestId("backtest-notes")).toHaveTextContent("1 of 3 traces judged so far.");

    store.held.get("trace_1")?.();
    store.held.get("trace_3")?.();
    await waitFor(() =>
      expect(screen.getByTestId("backtest-notes")).toHaveTextContent("1 of them did not run."),
    );
    expect(rowOfTrace("trace_1").getByTestId("backtest-verdict")).toHaveTextContent("pass");
    expect(rowOfTrace("trace_3").getByTestId("backtest-not-run-trace_3")).toBeInTheDocument();
  });

  /** @scenario "Backtest on a saved evaluation counts how many verdicts agree with the current version" */
  it("counts the agreeing verdicts and strikes through the stored one that changed", async () => {
    store.traceRows = [
      traceRowOf("trace_1", "Torn jacket, refund 129", {
        passed: true,
        previous: { ...STORED_FAIL, passed: true },
        agrees: true,
      }),
      traceRowOf("trace_3", "Gift return", {
        passed: true,
        previous: STORED_FAIL,
        agrees: false,
      }),
    ];
    renderPane({ monitorId: "monitor_1" });
    await user().click(screen.getByTestId("run-backtest"));

    await waitFor(() => expect(store.traceSent).toHaveLength(2));
    expect(store.traceSent[0]).toMatchObject({ monitorId: "monitor_1", window: { days: 7 } });
    await waitFor(() =>
      expect(screen.getByTestId("backtest-agreement")).toHaveTextContent(
        "1 of 2 agree with the current version",
      ),
    );
    const changed = screen.getByTestId("backtest-row-trace_3");
    expect(within(changed).getByTestId("backtest-was")).toHaveTextContent("was fail");
    expect(
      within(screen.getByTestId("backtest-row-trace_1")).queryByTestId("backtest-was"),
    ).not.toBeInTheDocument();
  });

  /** @scenario "Backtest on past traces says when no trace matched in the window" */
  it("says the query matched no trace in the window", async () => {
    store.traceRows = [];
    renderPane();
    await pickRange("Last 90 days");
    await user().click(screen.getByTestId("run-backtest"));

    expect(await screen.findByTestId("backtest-empty")).toHaveTextContent(
      "No trace in this range matches the query.",
    );
    expect(store.traceSent).toEqual([]);
  });

  /** @scenario "Backtest on past traces says why it was refused" */
  it("says to fix the query and runs again on Retry", async () => {
    store.traceRefusal = "validation_error";
    renderPane();
    await user().click(screen.getByTestId("run-backtest"));

    const failed = await screen.findByTestId("backtest-failed");
    expect(failed).toHaveTextContent("Fix it in What to evaluate.");
    await user().click(within(failed).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(store.listed).toHaveLength(2));
  });
});
