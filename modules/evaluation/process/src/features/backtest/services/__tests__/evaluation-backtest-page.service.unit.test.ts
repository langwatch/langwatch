/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  backtestRowOf,
  datasetRowsOf,
  judgedTraceOf,
} from "../../../../__tests__/support/evaluation-backtest-run.fixtures.ts";
import {
  backtestRunHarness,
  type BacktestWorld,
  passing,
  PROJECT_ID,
  RETENTION_DAYS,
} from "../../../../__tests__/support/evaluation-backtest-run.harness.ts";
import { budgetSpent } from "../../../../__tests__/support/online-evaluation-budget.fixtures.ts";
import { EVALUATION_BACKTEST_EVENT_TYPES } from "../../../../eventing/evaluation-backtest.events.ts";

const open: ReturnType<typeof backtestRunHarness>[] = [];
function harness(answers?: Partial<BacktestWorld>): ReturnType<typeof backtestRunHarness> {
  const opened = backtestRunHarness(answers);
  open.push(opened);
  return opened;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.close()));
});

const questionOf = (input: { data: unknown }) => JSON.stringify(input.data);

describe("Feature: Judging a background backtest", () => {
  /** @scenario "The worker judges one page at a time, in order" */
  it("judges 25 rows in pages of 10, 10 and 5, in order, then finishes", async () => {
    const opened = harness({ rows: datasetRowsOf(25) });
    const { backtestId } = await opened.start();

    expect(await opened.ended(backtestId)).toMatchObject({ status: "finished", judged: 25 });

    const pages = (await opened.eventsOf(backtestId)).filter(
      (event) => event.type === EVALUATION_BACKTEST_EVENT_TYPES.PAGE_JUDGED,
    );
    expect(pages.map(({ data }) => data)).toMatchObject([{ page: 1 }, { page: 2 }, { page: 3 }]);
    const rows = await opened.rowsOf(backtestId);
    expect(rows.map((row) => row.rowId)).toEqual(
      Array.from({ length: 25 }, (_, at) => `row-${at + 1}`),
    );
    expect(opened.calls).toHaveLength(25);
  });

  /** @scenario "A judged page keeps its rows and counts them once" */
  it("counts the judged and agreeing rows and the cost, and keeps each verdict", async () => {
    const labelOf = (row: number) => {
      if (row > 8) return "";
      return row > 6 ? "no" : "yes";
    };
    const opened = harness({ rows: datasetRowsOf(10, labelOf) });
    const { backtestId } = await opened.start();

    expect(await opened.ended(backtestId)).toMatchObject({
      judged: 10,
      errors: 0,
      agreement: { matched: 6, compared: 8 },
      costUsd: 2.5,
    });
    const rows = await opened.rowsOf(backtestId);
    expect(rows[6]).toMatchObject({
      rowId: "row-7",
      passed: true,
      details: "The refund was given.",
      expected: "no",
      agrees: false,
      costUsd: 0.25,
      excerpt: "Can I get a refund for order 7?",
    });
    expect(rows[9]).toMatchObject({ expected: null, agrees: null });
  });

  /** @scenario "A page's event holds row ids and verdicts, never text" */
  it("records ids, verdicts and costs without reasoning, answers or text", async () => {
    const opened = harness({ rows: datasetRowsOf(2, () => "yes, refunded") });
    const { backtestId } = await opened.start();
    await opened.ended(backtestId);

    const events = await opened.eventsOf(backtestId);
    const judged = events.find(
      (event) => event.type === EVALUATION_BACKTEST_EVENT_TYPES.PAGE_JUDGED,
    );
    expect(judged?.data).toMatchObject({
      rows: [
        { rowId: "row-1", status: "processed", passed: true, costUsd: 0.25 },
        { rowId: "row-2", status: "processed", passed: true, costUsd: 0.25 },
      ],
    });
    const recorded = JSON.stringify(events);
    expect(recorded).not.toContain("The refund was given.");
    expect(recorded).not.toContain("yes, refunded");
    expect(recorded).not.toContain("for order");
  });

  /** @scenario "A page delivered twice is judged and counted once" */
  it("calls no evaluator and counts nothing again for a page it already judged", async () => {
    const opened = harness({ rows: datasetRowsOf(15) });
    let deliveredAgain = false;
    opened.world.judge = async () => {
      // Page 2 is under way, so the run is open when page 1 comes back.
      if (opened.calls.length > 10 && !deliveredAgain) {
        deliveredAgain = true;
        const { backtestId } = await starting;
        await opened.pages.judgePage({ projectId: PROJECT_ID, backtestId, page: 1 });
      }
      return passing;
    };
    const starting = opened.start();
    const { backtestId } = await starting;

    expect(await opened.ended(backtestId)).toMatchObject({ judged: 15, costUsd: 3.75 });
    expect(deliveredAgain).toBe(true);
    expect(opened.calls).toHaveLength(15);
    expect(opened.costs).toHaveLength(15);
  });

  /** @scenario "A page interrupted half way is not paid for again" */
  it("answers claimed rows as interrupted without calling the evaluator, and goes on", async () => {
    const opened = harness({ rows: datasetRowsOf(12) });
    let claimed = false;
    opened.world.judge = async () => {
      if (!claimed) {
        claimed = true;
        const { backtestId } = await starting;
        await opened.rows.upsertRows({
          projectId: PROJECT_ID,
          backtestId,
          rows: [10, 11].map((position) =>
            backtestRowOf({ position, status: "claimed", details: null, costUsd: null }),
          ),
        });
      }
      return passing;
    };
    const starting = opened.start();
    const { backtestId } = await starting;

    const run = await opened.ended(backtestId);

    expect(run).toMatchObject({ status: "finished", judged: 12, errors: 2, hasLateCosts: true });
    expect(opened.calls).toHaveLength(10);
    const rows = await opened.rowsOf(backtestId);
    expect(rows.slice(10)).toMatchObject([
      { status: "error", details: "The run was interrupted while this row was judged." },
      { status: "error", details: "The run was interrupted while this row was judged." },
    ]);
  });

  /** @scenario "A row's cost is written once, as a test's" */
  it("writes each cost as a test's, under an id made of the run and the row", async () => {
    const opened = harness({ rows: datasetRowsOf(2) });
    const { backtestId } = await opened.start();
    await opened.ended(backtestId);

    expect(opened.costs).toMatchObject([
      { id: `evaluation-backtest:${backtestId}:row-1`, costType: "EVALUATION_TEST", amount: 0.25 },
      { id: `evaluation-backtest:${backtestId}:row-2`, costType: "EVALUATION_TEST", amount: 0.25 },
    ]);
  });

  /** @scenario "A failing row does not end the run" */
  it("keeps a failing row as an error and judges the next page", async () => {
    const opened = harness({
      rows: datasetRowsOf(11),
      judge: async (input) =>
        questionOf(input).includes("order 3?")
          ? { status: "error", error_type: "Unavailable", details: "No answer.", traceback: [] }
          : passing,
    });
    const { backtestId } = await opened.start();

    expect(await opened.ended(backtestId)).toMatchObject({
      status: "finished",
      judged: 11,
      errors: 1,
    });
    expect((await opened.rowsOf(backtestId))[2]).toMatchObject({ rowId: "row-3", status: "error" });
  });

  /** @scenario "A spent budget ends the run before the next page" */
  it("ends as stopped naming the budget, and keeps the rows judged so far", async () => {
    const opened = harness({ rows: datasetRowsOf(30) });
    opened.world.judge = async () => {
      opened.world.budget = budgetSpent({ resumesAt: Date.UTC(2027, 0, 1) });
      return passing;
    };
    const { backtestId } = await opened.start();

    expect(await opened.ended(backtestId)).toMatchObject({
      status: "stopped",
      judged: 10,
      spentBudget: { name: "Company AI", resumesAt: "2027-01-01T00:00:00Z" },
    });
    expect(opened.calls).toHaveLength(10);
    expect(await opened.rowsOf(backtestId)).toHaveLength(10);
    // A kept reading of a moment ago could miss what the page before spent.
    expect(opened.budgetChecks.every((check) => check.isFresh === true)).toBe(true);
  });

  /** @scenario "Stopping a run takes effect before the next page" */
  it("keeps the page under way and judges no other", async () => {
    const opened = harness({ rows: datasetRowsOf(300) });
    let stopped = false;
    opened.world.judge = async () => {
      if (opened.calls.length > 20 && !stopped) {
        stopped = true;
        const { backtestId } = await starting;
        await opened.reads.stop({ projectId: PROJECT_ID, backtestId });
      }
      return passing;
    };
    const starting = opened.start();
    const { backtestId } = await starting;

    expect(await opened.ended(backtestId)).toMatchObject({
      status: "stopped",
      judged: 30,
      spentBudget: null,
    });
    expect(opened.calls).toHaveLength(30);
  });

  /** @scenario "Stopping a run takes effect before the next page" */
  it("judges nothing when the stop is recorded while the page is prepared", async () => {
    const opened = harness({ rows: datasetRowsOf(20) });
    const starting = opened.start();
    vi.spyOn(opened.rows, "findBetween").mockImplementationOnce(async () => {
      const { backtestId } = await starting;
      await opened.reads.stop({ projectId: PROJECT_ID, backtestId });
      await vi.waitFor(async () =>
        expect(await opened.getRun(backtestId)).toMatchObject({ status: "stopping" }),
      );
      return [];
    });
    const { backtestId } = await starting;

    expect(await opened.ended(backtestId)).toMatchObject({ status: "stopped", judged: 0 });
    expect(opened.calls).toHaveLength(0);
  });

  /** @scenario "Stopping a run takes effect before the next page" */
  it("claims and judges nothing when the stop comes while the page reads its rows", async () => {
    const opened = harness({ rows: datasetRowsOf(20) });
    const starting = opened.start();
    const stop = async () => {
      opened.world.onDatasetRead = async () => {};
      const { backtestId } = await starting;
      await opened.reads.stop({ projectId: PROJECT_ID, backtestId });
      await vi.waitFor(async () =>
        expect(await opened.getRun(backtestId)).toMatchObject({ status: "stopping" }),
      );
    };
    // Set once the page has checked the run, so the stop reaches it during the read.
    vi.spyOn(opened.rows, "findBetween").mockImplementationOnce(async () => {
      opened.world.onDatasetRead = stop;
      return [];
    });
    const { backtestId } = await starting;

    expect(await opened.ended(backtestId)).toMatchObject({ status: "stopped", judged: 0 });
    expect(opened.calls).toHaveLength(0);
    const range = { projectId: PROJECT_ID, backtestId, start: 0, end: 20 };
    expect(await opened.rows.findBetween(range)).toEqual([]);
  });

  /** @scenario "Stopping a run that already ended changes nothing" */
  it("leaves a finished run finished", async () => {
    const opened = harness({ rows: datasetRowsOf(3) });
    const { backtestId } = await opened.start();
    await opened.ended(backtestId);
    const before = await opened.eventsOf(backtestId);

    await opened.reads.stop({ projectId: PROJECT_ID, backtestId });

    expect(await opened.eventsOf(backtestId)).toHaveLength(before.length);
    expect(await opened.getRun(backtestId)).toMatchObject({ status: "finished" });
  });

  it("refuses to stop a run the project does not have", async () => {
    await expect(
      harness().reads.stop({ projectId: PROJECT_ID, backtestId: "unknown" }),
    ).rejects.toMatchObject({ code: "online_evaluation_backtest_run_not_found" });
  });

  /** @scenario "A page that cannot be judged ends the run with its reason" */
  it("ends as failed with the dataset's refusal, and keeps the rows judged so far", async () => {
    const opened = harness({ rows: datasetRowsOf(30) });
    opened.world.judge = async () => {
      opened.world.rows = null;
      return passing;
    };
    const { backtestId } = await opened.start();

    expect(await opened.ended(backtestId)).toMatchObject({
      status: "failed",
      errorCode: "online_evaluation_backtest_dataset_not_found",
      judged: 10,
    });
    expect(await opened.rowsOf(backtestId)).toHaveLength(10);
  });

  /** @scenario "A run and its rows follow the project's retention" */
  it("stamps the run and its rows with the days the project keeps its traces", async () => {
    const opened = harness({ rows: datasetRowsOf(3) });
    const { backtestId } = await opened.start();
    await opened.ended(backtestId);

    expect([...opened.stamped.runs]).toEqual([RETENTION_DAYS]);
    expect([...opened.stamped.rows]).toEqual([RETENTION_DAYS]);
  });

  /** @scenario "A run and its rows follow the project's retention" */
  it("keeps a trace's row for what is left of its trace, a day at least", async () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = nowInstant().epochMilliseconds;
    const opened = harness({
      traces: ["a", "b"].map((id) => judgedTraceOf(`trace-${id}`)),
      traceStarts: { "trace-a": now - 20 * DAY_MS, "trace-b": now - 40 * DAY_MS },
    });
    const { backtestId } = await opened.start({
      source: { kind: "traces", window: { days: 7 }, limit: 200 },
    });
    await opened.ended(backtestId);

    expect([...opened.stamped.runs]).toEqual([RETENTION_DAYS]);
    expect([...opened.stamped.rows]).toEqual([RETENTION_DAYS - 20, 1]);
  });

  /** @scenario "A trace erased while its page is judged leaves no row" */
  it("lists no row of an erased trace while the clean-up after the write fails", async () => {
    const traces = ["a", "b"].map((id) => judgedTraceOf(`trace-${id}`));
    const opened = harness({ traces });
    const store = opened.rows.upsertRows.bind(opened.rows);
    vi.spyOn(opened.rows, "upsertRows").mockImplementation(async (input) => {
      await store(input);
      if (input.rows.every((row) => row.status === "claimed")) return;
      opened.erased.add("trace-b");
      opened.world.isErasureLookupDown = true;
    });
    const { backtestId } = await opened.start({
      source: { kind: "traces", window: { days: 7 }, limit: 200 },
    });

    const range = { projectId: PROJECT_ID, backtestId, start: 0, end: 2 };
    await vi.waitFor(async () =>
      expect(await opened.rows.findBetween(range)).toMatchObject([
        { rowId: "trace-a", status: "processed" },
        { rowId: "trace-b", status: "processed" },
      ]),
    );
    expect((await opened.rowsOf(backtestId)).map((row) => row.rowId)).toEqual(["trace-a"]);
  });

  /** @scenario "A trace erased while its page is judged leaves no row" */
  it("deletes the row it wrote on a trace erased meanwhile, and keeps the others", async () => {
    const traces = ["a", "b"].map((id) => judgedTraceOf(`trace-${id}`));
    const opened = harness({ traces, erasedWhileJudged: ["trace-b"] });
    const { backtestId } = await opened.start({
      source: { kind: "traces", window: { days: 7 }, limit: 200 },
    });

    expect(await opened.ended(backtestId)).toMatchObject({ status: "finished" });
    expect((await opened.rowsOf(backtestId)).map((row) => row.rowId)).toEqual(["trace-a"]);
  });

  /** @scenario "A failed look for erased traces keeps the page's paid verdicts" */
  it("keeps the verdicts when the look for erased traces fails once after the calls", async () => {
    const traces = ["a", "b"].map((id) => judgedTraceOf(`trace-${id}`));
    const opened = harness({ traces, erasedWhileJudged: ["trace-b"] });
    opened.world.onTracesJudged = () => {
      opened.world.isErasureLookupDown = true;
    };
    const store = opened.rows.upsertRows.bind(opened.rows);
    vi.spyOn(opened.rows, "upsertRows").mockImplementation(async (input) => {
      opened.world.isErasureLookupDown = false;
      await store(input);
    });
    const { backtestId } = await opened.start({
      source: { kind: "traces", window: { days: 7 }, limit: 200 },
    });
    await opened.ended(backtestId);

    const range = { projectId: PROJECT_ID, backtestId, start: 0, end: 2 };
    expect(await opened.rows.findBetween(range)).toMatchObject([
      { rowId: "trace-a", status: "processed" },
    ]);
  });

  it("answers a picked trace the query no longer finds as skipped, in its own place", async () => {
    const traces = ["a", "b", "c"].map((id) => judgedTraceOf(`trace-${id}`));
    const opened = harness({ traces, gone: ["trace-b"] });
    const { backtestId } = await opened.start({
      source: { kind: "traces", window: { days: 7 }, limit: 200 },
    });
    await opened.ended(backtestId);

    expect(await opened.rowsOf(backtestId)).toMatchObject([
      { rowId: "trace-a", status: "processed" },
      { rowId: "trace-b", status: "skipped", details: "This trace no longer matches the query." },
      { rowId: "trace-c", status: "processed" },
    ]);
  });
});
