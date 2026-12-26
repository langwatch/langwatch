/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  datasetRowsOf,
  judgedTraceOf,
} from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import {
  backtestRunHarness,
  type BacktestWorld,
  DATASET_ID,
  PROJECT_ID,
  startInputOf,
  USER,
} from "../../../../__tests__/support/evaluation-backtest-run.harness.ts";
import { budgetSpent } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import type { EvaluationBacktestStarted } from "../../../../eventing/evaluation-backtest.events.ts";

const open: ReturnType<typeof backtestRunHarness>[] = [];
function harness(answers?: Partial<BacktestWorld>): ReturnType<typeof backtestRunHarness> {
  const opened = backtestRunHarness(answers);
  open.push(opened);
  return opened;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.close()));
});

const source = {
  kind: "dataset" as const,
  datasetId: DATASET_ID,
  columns: { input: "question" },
  expectedColumn: "label",
  limit: 1000,
};
const tracesSource = { kind: "traces", window: { days: 7 }, limit: 200 } as const;

const latest = { input: { projectId: PROJECT_ID, monitorId: null }, by: USER };

/** What the run's first event recorded. */
async function startedOf(
  { eventsOf }: ReturnType<typeof backtestRunHarness>,
  backtestId: string,
): Promise<EvaluationBacktestStarted> {
  const [event] = await eventsOf(backtestId);
  return event?.data as EvaluationBacktestStarted;
}

describe("Feature: Starting a background backtest", () => {
  /** @scenario "Starting a backtest on a dataset records the draft and the picks" */
  it("records the draft, the columns, the member and the pages", async () => {
    const opened = harness({ rows: datasetRowsOf(5000) });

    const answer = await opened.start({
      monitorId: "monitor-1",
      source: { ...source, limit: 300 },
    });

    expect(answer.total).toBe(300);
    const { draft } = startInputOf();
    expect(await startedOf(opened, answer.backtestId)).toMatchObject({
      total: 300,
      pages: 30,
      monitorId: "monitor-1",
      userId: USER.id,
      definition: {
        draft,
        source: {
          kind: "dataset",
          datasetId: DATASET_ID,
          columns: { input: "question" },
          expectedColumn: "label",
        },
      },
    });
  });

  /** @scenario "Starting a backtest on past traces records the traces it will judge" */
  it("records the matched traces' ids and the window, and no text", async () => {
    const traces = Array.from({ length: 230 }, (_, at) => judgedTraceOf(`trace-${at}`));
    const opened = harness({ traces });

    const { backtestId, total } = await opened.start({ source: tracesSource });

    expect(total).toBe(200);
    const started = await startedOf(opened, backtestId);
    expect(started.definition.source).toEqual({
      kind: "traces",
      window: { from: "2026-12-17T00:00:00Z", to: "2026-12-24T00:00:00Z" },
      picks: traces.slice(0, 200).map(({ traceId }) => ({ traceId })),
    });
    expect(JSON.stringify(started)).not.toContain("What the customer said");
  });

  /** @scenario "A backtest on past traces keeps to the conditions a match must meet" */
  it("reads the traces under the draft's conditions, and keeps them for its pages", async () => {
    const opened = harness({ traces: [judgedTraceOf("trace-1")] });
    const preconditions = [{ field: "input", rule: "contains", value: "refund" }] as const;
    const draft = { ...startInputOf().draft, preconditions: [...preconditions] };

    const { backtestId } = await opened.start({ draft, source: tracesSource });

    expect(opened.previews).toMatchObject([{ preconditions, limit: 200 }]);
    const started = await startedOf(opened, backtestId);
    expect(started.definition.draft).toMatchObject({ preconditions });
  });

  /** @scenario "A dataset shorter than the count is judged whole" */
  it("records the dataset's own count when it is shorter", async () => {
    const opened = harness({ rows: datasetRowsOf(120) });

    const { backtestId, total } = await opened.start({ source: { ...source, limit: 500 } });

    expect(total).toBe(120);
    expect(await startedOf(opened, backtestId)).toMatchObject({ total: 120, pages: 12 });
  });

  /** @scenario "A backtest with nothing to judge is refused at the start" */
  it.each([
    ["an empty dataset", source],
    ["a query that matches no trace", tracesSource],
  ])("refuses %s", async (_name, picked) => {
    const opened = harness();
    await expect(opened.start({ source: picked })).rejects.toMatchObject({
      code: "online_evaluation_backtest_empty",
    });
    expect((await opened.reads.getRun(latest)).run).toBeNull();
  });

  /** @scenario "A backtest that could not run is refused at the start" */
  it("refuses an archived dataset, a missing column and a topics draft, as a short one", async () => {
    const opened = harness({ rows: null });
    await expect(opened.start()).rejects.toMatchObject({
      code: "online_evaluation_backtest_dataset_not_found",
    });
    opened.world.rows = datasetRowsOf(3);
    await expect(
      opened.start({ source: { ...source, columns: { input: "deleted" } } }),
    ).rejects.toMatchObject({ code: "online_evaluation_backtest_column_missing" });
    await expect(
      opened.start({
        draft: {
          ...startInputOf().draft,
          level: "batch",
          evaluatorType: "langwatch/topic_clustering",
          engine: { kind: "specialised", evaluatorType: "langwatch/topic_clustering" },
        },
      }),
    ).rejects.toMatchObject({ code: "online_evaluation_backtest_topics_unsupported" });
    expect((await opened.reads.getRun(latest)).run).toBeNull();
  });

  /** @scenario "A backtest is refused at the start when a budget is spent" */
  it("refuses it naming the spent budget, and records nothing", async () => {
    const opened = harness({ rows: datasetRowsOf(20), budget: budgetSpent() });
    await expect(opened.start()).rejects.toMatchObject({
      code: "online_evaluation_test_budget_spent",
      meta: { budget: "Company AI" },
    });
    expect((await opened.reads.getRun(latest)).run).toBeNull();
    expect(opened.calls).toEqual([]);
  });

  it("refuses a project without the editor", async () => {
    const opened = harness({ rows: datasetRowsOf(20), flag: false });
    await expect(opened.start()).rejects.toMatchObject({
      code: "online_evaluation_test_unavailable",
    });
  });
});
