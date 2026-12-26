/**
 * @vitest-environment jsdom
 *
 * A backtest above 100 rows from the Backtest tab, over API fixtures that keep what they are sent
 * and answer the run a test stores.
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationBacktestRun,
  OnlineEvaluationBacktestRunRow,
} from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MonitorApiMap } from "../../../behavior/monitor-api.ts";
import { renderWithMonitorHost } from "../../../testing.tsx";
import { BacktestPane } from "../backtest-pane.tsx";

type RunRead = { projectId: string; monitorId: string | null; backtestId?: string };
type RowsRead = { backtestId: string; only: "all" | "disagrees"; page: number };
type Polled = { state: { data?: unknown; dataUpdatedAt: number; status?: "error" | "success" } };
type Polling = {
  refetchInterval: (query: Polled) => number | false;
  refetchOnMount?: boolean | "always";
};

const store = vi.hoisted(() => ({
  run: null as OnlineEvaluationBacktestRun | null,
  rows: [] as OnlineEvaluationBacktestRunRow[],
  /** Undefined when the dataset could not be counted. */
  rowCount: 5000 as number | undefined,
  isCountingRows: false,
  /** Whether the read of the run, or of its rows, fails. */
  isRunUnread: false,
  isRowsUnread: false,
  /** How often a failed read was asked again. */
  retries: [] as ("run" | "rows")[],
  readAt: 100,
  started: [] as Record<string, unknown>[],
  stopped: [] as Record<string, unknown>[],
  refusal: undefined as string | undefined,
  runReads: [] as RunRead[],
  rowsReads: [] as RowsRead[],
  polling: undefined as Polling | undefined,
  rowsPolling: undefined as Polling | undefined,
  /** The rows a backtest run in the pane answers with. */
  paneRows: [] as OnlineEvaluationBacktestResult["rows"],
}));

const PAGE = 50;

vi.mock("@langwatch/dataset-client", () => ({
  datasetClient: createApiFixture(
    {
      dataset: createApiFixture(
        {
          getAll: {
            useQuery: () => ({
              data: [
                {
                  id: "dataset_1",
                  name: "Refund QA",
                  columnTypes: ["input", "label"].map((name) => ({ name, type: "string" })),
                },
              ],
              isLoading: false,
              isError: false,
              refetch: () => Promise.resolve(),
            }),
          },
          recordCounts: {
            useQuery: ({ datasetIds }: { datasetIds: string[] }) => ({
              data:
                store.rowCount === undefined || store.isCountingRows
                  ? undefined
                  : datasetIds.map((datasetId) => ({ datasetId, recordCount: store.rowCount })),
              isLoading: store.isCountingRows,
            }),
          },
        } as never,
        "datasetClient.dataset",
      ),
    } as never,
    "datasetClient",
  ),
}));

vi.mock("../../../behavior/monitor-api.ts", async () => {
  const { useState } = await import("react");
  /** A mutation that keeps its refusal, as the client does until the next try. */
  const useMutationOf = <Input, Output>(
    answer: (input: Input) => Output,
    options: { onSuccess?: (output: Output) => void },
  ) => {
    const [error, setError] = useState<Error | null>(null);
    const mutate = (input: Input, call?: { onSuccess?: () => void }) => {
      if (store.refusal !== undefined) return setError(new Error(store.refusal));
      setError(null);
      options.onSuccess?.(answer(input));
      call?.onSuccess?.();
    };
    return { mutate, error, isPending: false };
  };
  return {
    monitorApi: createApiFixture<MonitorApiMap>(
      {
        evaluations: createApiFixture(
          {
            backtestOnlineEvaluation: {
              useMutation: () => ({
                mutateAsync: ({ page }: { page: number }) =>
                  Promise.resolve({
                    rows: page === 1 ? store.paneRows : [],
                    rowCount: store.rowCount ?? 0,
                    agreement: { matched: 0, compared: 0 },
                    totalCostUsd: 0.002,
                    hasLateCosts: false,
                  }),
              }),
            },
            backtestOnlineEvaluationOnTraces: { useMutation: () => ({ mutateAsync: vi.fn() }) },
            getOnlineEvaluationBacktestRun: {
              useQuery: (input: RunRead, options: Polling) => {
                store.runReads.push(input);
                store.polling = options;
                return {
                  data: store.isRunUnread ? undefined : { run: store.run },
                  isError: store.isRunUnread,
                  dataUpdatedAt: store.readAt,
                  refetch: () => store.retries.push("run"),
                };
              },
            },
            listOnlineEvaluationBacktestRunRows: {
              useQuery: (input: RowsRead, options: Polling) => {
                store.rowsReads.push(input);
                store.rowsPolling = options;
                const kept = store.rows.filter(
                  ({ agrees }) => input.only === "all" || agrees === false,
                );
                const start = (input.page - 1) * PAGE;
                if (store.isRowsUnread) {
                  const refetch = () => store.retries.push("rows");
                  return { data: undefined, isLoading: false, isError: true, refetch };
                }
                return {
                  data: {
                    rows: kept.slice(start, start + PAGE),
                    hasMore: kept.length > start + PAGE,
                  },
                  isLoading: false,
                  isError: false,
                  refetch: vi.fn(),
                };
              },
            },
            startOnlineEvaluationBacktestRun: {
              useMutation: (options: { onSuccess: (output: unknown) => void }) =>
                useMutationOf((input: Record<string, unknown>) => {
                  store.started.push(input);
                  return { backtestId: "backtest_1", total: 500 };
                }, options),
            },
            stopOnlineEvaluationBacktestRun: {
              useMutation: (options: { onSuccess: (output: unknown) => void }) =>
                useMutationOf((input: Record<string, unknown>) => {
                  store.stopped.push(input);
                  return { requested: true };
                }, options),
            },
          } as never,
          "monitorApi.evaluations",
        ),
        useUtils: () => ({}),
      } as never,
      "monitorApi",
    ),
  };
});

const DRAFT = {
  statement: "SELECT TraceId, CapturedInput AS input FROM traces",
  write: {
    type: "evaluator" as const,
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Was a refund given? {{input}}" },
    engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const },
  },
  level: "trace" as const,
  savedCodeEvaluatorId: undefined,
};

function runOf(overrides: Partial<OnlineEvaluationBacktestRun> = {}): OnlineEvaluationBacktestRun {
  return {
    backtestId: "backtest_1",
    draft: {
      level: DRAFT.level,
      query: DRAFT.statement,
      evaluatorType: DRAFT.write.evaluatorType,
      settings: DRAFT.write.settings,
      engine: DRAFT.write.engine,
    },
    source: "dataset",
    expectedColumn: "label",
    status: "running",
    spentBudget: null,
    errorCode: null,
    total: 300,
    judged: 120,
    errors: 0,
    agreement: { matched: 80, compared: 100 },
    costUsd: 0.24,
    hasLateCosts: false,
    tally: { answers: [], scores: null },
    startedAt: "2026-12-24T14:02:00Z",
    finishedAt: null,
    ...overrides,
  };
}

function rowsOf(count: number, agrees: boolean): OnlineEvaluationBacktestRunRow[] {
  return Array.from({ length: count }, (_unused, index) => ({
    rowId: `${agrees ? "agrees" : "differs"}_${index + 1}`,
    conversationId: null,
    status: "processed",
    passed: true,
    score: null,
    label: null,
    details: null,
    excerpt: `Refund ${index + 1}`,
    expected: agrees ? "yes" : "no",
    previous: null,
    agrees,
    costUsd: 0.002,
  }));
}

beforeEach(() => {
  store.run = null;
  store.rows = rowsOf(2, true);
  store.rowCount = 5000;
  store.isCountingRows = false;
  store.isRunUnread = false;
  store.isRowsUnread = false;
  store.retries = [];
  store.readAt = 100;
  store.started = [];
  store.stopped = [];
  store.refusal = undefined;
  store.runReads = [];
  store.rowsReads = [];
  store.paneRows = [];
});

const user = () => userEvent.setup({ pointerEventsCheck: 0 });

function pane({
  monitorId,
  canViewCost = true,
}: { monitorId?: string; canViewCost?: boolean } = {}) {
  return (
    <BacktestPane
      projectId="project_1"
      draft={DRAFT as never}
      variables={["input"]}
      blockedReason={undefined}
      canViewCost={canViewCost}
      monitorId={monitorId}
      estimate={{ costPerCallUsd: 0.002 }}
    />
  );
}

async function pickDatasetRows(count: string) {
  await user().click(screen.getByText("Dataset"));
  await user().selectOptions(await screen.findByTestId("backtest-dataset"), "dataset_1");
  await user().selectOptions(screen.getByTestId("test-count"), count);
}

async function runLong() {
  await user().click(screen.getByTestId("run-backtest"));
  return screen.findByRole("dialog");
}

const pollMs = (options: Polling | undefined, run: unknown, dataUpdatedAt = 0) =>
  options?.refetchInterval({ state: { data: { run }, dataUpdatedAt } });
const pollMsInError = (options: Polling | undefined, run: unknown) =>
  options?.refetchInterval({ state: { data: { run }, dataUpdatedAt: 0, status: "error" } });

async function confirmLong() {
  await user().click(within(await runLong()).getByRole("button", { name: "Run backtest" }));
}

/** A verdict of a short run, which answers the variables it was judged with. */
const PANE_ROW = {
  ...rowsOf(1, true)[0]!,
  rowId: "pane_1",
  variables: { input: "Read in the pane" },
};

/** A short run on 20 rows, answered with one verdict titled "Read in the pane". */
async function runShort() {
  store.paneRows = [PANE_ROW];
  await user().selectOptions(screen.getByTestId("test-count"), "20");
  await user().click(screen.getByTestId("run-backtest"));
  expect(await screen.findByTestId("backtest-row-pane_1")).toBeInTheDocument();
}

describe("given a backtest above 100 rows", () => {
  /** @scenario "A long backtest asks first and shows its cost" */
  it("asks with the cost, starts nothing when cancelled, and starts once confirmed", async () => {
    renderWithMonitorHost(pane());
    await pickDatasetRows("500");
    await user().selectOptions(screen.getByTestId("backtest-expected"), "label");

    const asked = await runLong();
    expect(asked).toHaveTextContent("Run the judge on 500 rows?");
    expect(asked).toHaveTextContent(
      "Costs about $1.00. It runs in the background, so you can leave this page.",
    );
    await user().click(within(asked).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(store.started).toEqual([]);

    await user().click(within(await runLong()).getByRole("button", { name: "Run backtest" }));
    expect(store.started).toEqual([
      expect.objectContaining({
        projectId: "project_1",
        monitorId: null,
        draft: expect.objectContaining({ query: DRAFT.statement }),
        source: {
          kind: "dataset",
          datasetId: "dataset_1",
          columns: { input: "input" },
          expectedColumn: "label",
          limit: 500,
        },
      }),
    ]);
    expect(store.runReads.at(-1)).toMatchObject({ backtestId: "backtest_1" });
    expect(screen.getByTestId("background-backtest-starting")).toBeInTheDocument();
    expect(pollMs(store.polling, null)).toBeGreaterThan(0);
  });

  /** @scenario "A long backtest on past traces sends its range and the saved evaluation" */
  it("sends the range, 200 traces and the saved evaluation", async () => {
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await user().selectOptions(screen.getByTestId("test-count"), "200");
    const asked = await runLong();
    expect(asked).toHaveTextContent("Run the judge on up to 200 traces?");
    await user().click(within(asked).getByRole("button", { name: "Run backtest" }));
    expect(store.started).toEqual([
      expect.objectContaining({
        monitorId: "monitor_1",
        source: { kind: "traces", window: { days: 7 }, limit: 200 },
      }),
    ]);
  });

  /** @scenario "A background backtest that ended early says why" */
  it("says why a start was refused, and starts nothing", async () => {
    store.refusal = "online_evaluation_backtest_empty";
    renderWithMonitorHost(pane());
    await user().selectOptions(screen.getByTestId("test-count"), "200");
    await user().click(within(await runLong()).getByRole("button", { name: "Run backtest" }));
    expect(await screen.findByTestId("background-backtest-refused")).toHaveTextContent(
      "There is nothing to judge. Pick another range or dataset.",
    );
    expect(store.started).toEqual([]);
  });

  /** @scenario "A refused background backtest keeps the verdicts of the short run" */
  it("keeps the short run's verdicts, and forgets the refusal once other picks are run", async () => {
    renderWithMonitorHost(pane());
    await pickDatasetRows("20");
    await runShort();
    store.refusal = "online_evaluation_backtest_empty";
    await user().selectOptions(screen.getByTestId("test-count"), "500");
    await confirmLong();
    expect(await screen.findByTestId("background-backtest-refused")).toBeInTheDocument();

    await user().selectOptions(screen.getByTestId("test-count"), "20");
    expect(screen.queryByTestId("background-backtest-refused")).toBeNull();
    expect(screen.getByTestId("backtest-row-pane_1")).toBeInTheDocument();

    await runShort();
    await user().selectOptions(screen.getByTestId("test-count"), "500");
    expect(screen.queryByTestId("background-backtest-refused")).toBeNull();
  });

  /** @scenario "A long backtest on a dataset waits for its row count" */
  it("waits while the rows are counted, and says up to 500 when they cannot be", async () => {
    store.isCountingRows = true;
    const { unmount } = renderWithMonitorHost(pane());
    await pickDatasetRows("500");
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
    unmount();

    store.isCountingRows = false;
    store.rowCount = undefined;
    renderWithMonitorHost(pane());
    await pickDatasetRows("500");
    expect(await runLong()).toHaveTextContent("Run the judge on up to 500 rows?");
  });

  /** @scenario "Starting a background backtest keeps its source open" */
  it("stays on the dataset while the run started there cannot be read yet", async () => {
    store.run = runOf({ status: "finished" });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await user().selectOptions(screen.getByTestId("backtest-dataset"), "dataset_1");
    await user().selectOptions(screen.getByTestId("test-count"), "500");
    const asked = await runLong();
    store.run = null;
    await user().click(within(asked).getByRole("button", { name: "Run backtest" }));
    expect(screen.getByTestId("background-backtest-starting")).toBeInTheDocument();
    expect(screen.getByTestId("backtest-dataset")).toBeInTheDocument();
  });

  /** @scenario "A background backtest that cannot be read says so" */
  it("stops saying Starting when the run is still not there after a minute", async () => {
    renderWithMonitorHost(pane());
    await pickDatasetRows("500");
    await confirmLong();
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
    store.readAt = nowInstant().epochMilliseconds + 61_000;
    await user().selectOptions(screen.getByTestId("test-count"), "1000");

    expect(screen.getByTestId("background-backtest-late")).toHaveTextContent(
      "The backtest has not started yet. Check again later.",
    );
    expect(screen.queryByTestId("background-backtest-starting")).toBeNull();
    expect(screen.getByTestId("run-backtest")).toBeEnabled();
    expect(pollMs(store.polling, null, store.readAt)).toBeGreaterThan(10_000);
    // Once it is there, a long run is read as often as any other.
    expect(pollMs(store.polling, runOf(), store.readAt)).toBeLessThan(10_000);
  });
});

describe("given a background backtest", () => {
  /** @scenario "A background backtest shows its progress while it runs" */
  it("shows its progress, agreement, cost and verdicts, and reads it again until it ends", async () => {
    store.run = runOf();
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    const progress = screen.getByTestId("background-backtest-progress");
    expect(progress).toHaveTextContent(
      "120 of 300 rows judged so far. You can leave this page. Cost $0.24.",
    );
    expect(screen.getByTestId("backtest-agreement")).toHaveTextContent("Matches label: 80 of 100");
    expect(screen.getByTestId("backtest-row-agrees_1")).toHaveTextContent("Refund 1");
    expect(pollMs(store.polling, store.run)).toBeGreaterThan(0);
    expect(pollMs(store.polling, runOf({ status: "finished" }))).toBe(false);

    await pickDatasetRows("500");
    expect(screen.getByTestId("run-backtest")).toBeDisabled();
    await user().selectOptions(screen.getByTestId("test-count"), "20");
    expect(screen.getByTestId("run-backtest")).toBeEnabled();
  });

  /** @scenario "A background backtest shows its progress while it runs" */
  it("reads the verdicts once more after the run ends", () => {
    store.run = runOf({ status: "finished", judged: 300 });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    expect(pollMs(store.rowsPolling, undefined, 50)).toBeGreaterThan(0);
    expect(pollMs(store.rowsPolling, undefined, 150)).toBe(false);
  });

  /** @scenario "A background backtest is found again after a reload" */
  it("opens on the run's source, and shows a run of a new evaluation that finished too", () => {
    store.run = runOf();
    const { unmount } = renderWithMonitorHost(pane());
    expect(screen.getByTestId("backtest-dataset")).toBeInTheDocument();
    expect(screen.getByTestId("background-backtest")).toHaveTextContent("Backtest started 24 Dec");
    unmount();

    store.run = runOf({ status: "finished", judged: 300 });
    renderWithMonitorHost(pane());
    expect(screen.getByTestId("backtest-dataset")).toBeInTheDocument();
    expect(screen.getByTestId("background-backtest-progress")).toHaveTextContent(
      "300 of 300 rows judged.",
    );
    expect(screen.getByTestId("backtest-row-agrees_1")).toBeInTheDocument();
  });

  /** @scenario "A background backtest of another draft says so" */
  it("names a run on the same query with another prompt as another draft's", () => {
    const { draft } = runOf();
    store.run = runOf({ draft: { ...draft!, settings: { prompt: "Was the answer polite?" } } });
    renderWithMonitorHost(pane());
    expect(screen.getByTestId("background-backtest")).toHaveTextContent(
      "Backtest of another draft, started 24 Dec",
    );
  });

  /** @scenario "A background backtest stays on screen when it ends" */
  it("keeps a new evaluation's run that ends while the pane is open", async () => {
    store.run = runOf();
    renderWithMonitorHost(pane());
    store.run = runOf({ status: "finished", judged: 300 });
    await user().selectOptions(screen.getByTestId("test-count"), "50");
    expect(screen.getByTestId("background-backtest-progress")).toHaveTextContent(
      "300 of 300 rows judged.",
    );
  });

  /** @scenario "A background backtest stays on screen when it ends" */
  it("keeps it beside a short run made meanwhile, until a short run starts after it", async () => {
    store.run = runOf();
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await pickDatasetRows("20");
    await runShort();
    expect(screen.getByTestId("background-backtest")).toBeInTheDocument();

    store.run = runOf({ status: "finished", judged: 300 });
    await user().selectOptions(screen.getByTestId("test-count"), "50");
    await user().selectOptions(screen.getByTestId("test-count"), "20");
    expect(screen.getByTestId("background-backtest-progress")).toHaveTextContent("300 of 300");

    await runShort();
    expect(screen.queryByTestId("background-backtest")).toBeNull();
    expect(screen.getByTestId("backtest-dataset")).toBeInTheDocument();
  });

  /** @scenario "A background backtest on past traces compares with the current version" */
  it("strikes through the stored verdict that changed and counts the agreement", () => {
    const [kept, changed] = rowsOf(2, true);
    const previous = { status: "processed" as const, passed: false, score: null, label: null };
    store.run = runOf({
      source: "traces",
      expectedColumn: null,
      status: "finished",
      total: 2,
      judged: 2,
      agreement: { matched: 1, compared: 2 },
    });
    store.rows = [
      { ...kept!, rowId: "trace_1", expected: null, previous: { ...previous, passed: true } },
      { ...changed!, rowId: "trace_2", expected: null, previous, agrees: false },
    ];
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));

    expect(screen.getByTestId("backtest-agreement")).toHaveTextContent(
      "1 of 2 agree with the current version",
    );
    const row = within(screen.getByTestId("backtest-row-trace_2"));
    expect(row.getByTestId("backtest-was")).toHaveTextContent("was fail");
    expect(row.getByTestId("backtest-verdict")).toHaveTextContent("pass");
    const same = within(screen.getByTestId("backtest-row-trace_1"));
    expect(same.queryByTestId("backtest-was")).toBeNull();
  });

  /** @scenario "A background backtest counts how its verdicts fell" */
  it("shows the tally, and that no verdict could be compared or calls ran out of time", () => {
    store.run = runOf({
      status: "finished",
      judged: 300,
      agreement: { matched: 0, compared: 0 },
      hasLateCosts: true,
      tally: {
        answers: [
          { status: "processed", passed: true, label: null, count: 290 },
          { status: "error", passed: null, label: null, count: 10 },
        ],
        scores: null,
      },
    });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));

    expect(screen.getByTestId("background-backtest-tally")).toHaveTextContent("pass 290, error 10");
    const progress = screen.getByTestId("background-backtest-progress");
    expect(progress).toHaveTextContent("No verdict could be compared with label.");
    expect(progress).toHaveTextContent("Some calls ran out of time.");
  });

  /** @scenario "A background backtest that cannot be read says so" */
  it("offers Retry when the run cannot be read, and asks again more slowly", async () => {
    store.isRunUnread = true;
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    const notice = screen.getByTestId("background-backtest-unread");
    expect(notice).toHaveTextContent("Couldn't read the backtest.");
    await user().click(within(notice).getByRole("button", { name: "Retry" }));
    expect(store.retries).toEqual(["run"]);
    expect(pollMsInError(store.polling, runOf())).toBeGreaterThan(10_000);
    expect(pollMsInError(store.polling, null)).toBe(false);
  });

  /** @scenario "A background backtest that cannot be read says so" */
  it("offers Retry when its verdicts cannot be read, and stops asking once it is over", async () => {
    store.isRowsUnread = true;
    store.run = runOf({ status: "finished", judged: 300 });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    const notice = screen.getByTestId("backtest-rows-failed");
    expect(notice).toHaveTextContent("Couldn't load the verdicts.");
    await user().click(within(notice).getByRole("button", { name: "Retry" }));
    expect(store.retries).toEqual(["rows"]);
    expect(pollMsInError(store.rowsPolling, undefined)).toBe(false);
  });

  /** @scenario "A background backtest is found again after a reload" */
  it("reads the latest run afresh each time the pane opens", () => {
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    expect(store.polling?.refetchOnMount).toBe("always");
  });

  /** @scenario "A background backtest replaces the verdicts of an earlier short run" */
  it("shows the background run in place of an earlier run in the pane", async () => {
    store.paneRows = [PANE_ROW];
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await pickDatasetRows("20");
    await user().click(screen.getByTestId("run-backtest"));
    expect(await screen.findByText("Read in the pane")).toBeInTheDocument();

    await user().selectOptions(screen.getByTestId("test-count"), "500");
    const asked = await runLong();
    store.run = runOf({ status: "finished", total: 500, judged: 500 });
    await user().click(within(asked).getByRole("button", { name: "Run backtest" }));
    await user().selectOptions(screen.getByTestId("test-count"), "20");
    expect(screen.queryByText("Read in the pane")).toBeNull();
    expect(screen.getByTestId("background-backtest-progress")).toHaveTextContent("500");
  });

  /** @scenario "A member stops a background backtest" */
  it("asks the run to stop, then says how far it got", async () => {
    store.run = runOf();
    const { unmount } = renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await user().click(screen.getByTestId("stop-backtest"));
    expect(store.stopped).toEqual([{ projectId: "project_1", backtestId: "backtest_1" }]);
    unmount();

    store.run = runOf({ status: "stopped", judged: 130 });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    expect(screen.getByTestId("background-backtest-progress")).toHaveTextContent(
      "Stopped. 130 of 300 rows judged.",
    );
    expect(screen.queryByTestId("stop-backtest")).toBeNull();
  });

  /** @scenario "A member stops a background backtest" */
  it("says when a stop failed, on that run alone", async () => {
    store.run = runOf();
    store.refusal = "internal_error";
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await user().click(screen.getByTestId("stop-backtest"));
    expect(screen.getByTestId("background-backtest-stop-failed")).toHaveTextContent(
      "Couldn't stop the backtest. Try again.",
    );

    store.run = runOf({ backtestId: "backtest_2" });
    await user().selectOptions(screen.getByTestId("test-count"), "50");
    expect(screen.queryByTestId("background-backtest-stop-failed")).toBeNull();
  });

  /** @scenario "A background backtest can show only the verdicts that disagree" */
  it("reads the rows that disagree a page at a time", async () => {
    store.run = runOf({
      status: "finished",
      total: 120,
      judged: 120,
      agreement: { matched: 60, compared: 120 },
    });
    store.rows = [...rowsOf(60, true), ...rowsOf(60, false)];
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    await user().click(screen.getByText("Disagrees 60"));
    expect(screen.getByTestId("backtest-row-differs_50")).toBeInTheDocument();
    expect(screen.queryByTestId("backtest-row-agrees_1")).toBeNull();
    expect(screen.queryByTestId("backtest-row-differs_51")).toBeNull();

    await user().click(screen.getByRole("button", { name: /next/i }));
    expect(store.rowsReads.at(-1)).toMatchObject({ only: "disagrees", page: 2 });
    expect(screen.getByTestId("backtest-row-differs_60")).toBeInTheDocument();
  });

  /** @scenario "A background backtest that ended early says why" */
  it("names the spent budget and keeps the verdicts, and says when it stalled", () => {
    const spentBudget = { name: "Company AI", resumesAt: null };
    store.run = runOf({ status: "stopped", spentBudget });
    const { unmount } = renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    expect(screen.getByTestId("backtest-stopped")).toHaveTextContent(
      'The budget "Company AI" is spent.',
    );
    expect(screen.getByTestId("backtest-row-agrees_1")).toBeInTheDocument();
    unmount();

    store.run = runOf({ status: "failed", errorCode: "online_evaluation_backtest_stalled" });
    renderWithMonitorHost(pane({ monitorId: "monitor_1" }));
    expect(screen.getByTestId("background-backtest-failed")).toHaveTextContent(
      "The backtest stopped making progress. Run it again.",
    );
  });

  /** @scenario "A background backtest shows no cost to a member who may not see costs" */
  it("leaves the cost out for a member without cost:view", () => {
    store.run = runOf({ costUsd: null });
    renderWithMonitorHost(pane({ monitorId: "monitor_1", canViewCost: false }));
    const progress = screen.getByTestId("background-backtest-progress");
    expect(progress).toHaveTextContent("120 of 300 rows judged so far.");
    expect(progress).not.toHaveTextContent("Cost");
  });
});
