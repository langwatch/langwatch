/** @see modules/experiment/specs/experiment-compare-page.feature */
import { describe, expect, it } from "vitest";

import { compareColumnOf } from "../experiment-compare-column.ts";
import { columnOf, rowOf, runOf } from "./compare-fixtures.ts";

const NO_DATASET = {};

describe("compareColumnOf", () => {
  /** @scenario A column uses the latest finished run */
  it("shows the finished run when the newest one was stopped", () => {
    const runs = [runOf({ n: 1 }), runOf({ n: 2, stopped: true })];
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs }),
      runs,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("ready");
    expect(column.runNumber).toBe(1);
    expect(column.newerRunNotFinished).toBe(true);
  });

  /** @scenario A column holds back runs older than the list describes */
  it("is loading while the runs are behind the list", () => {
    const behind = [runOf({ n: 1 })];
    const ahead = [runOf({ n: 1 }), runOf({ n: 2 })];
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs: ahead }),
      runs: behind,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("loading");
    expect(Object.keys(column.scores)).toEqual([]);
  });

  /** @scenario An experiment with no finished run says so */
  it("has no finished run when the only run is still going", () => {
    const runs = [runOf({ n: 1, finished: false })];
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs }),
      runs,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("no-finished-run");
  });

  /** @scenario A failed read is shown as failed, never as empty */
  it("is failed when the runs failed to load", () => {
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs: [runOf()] }),
      runs: undefined,
      failed: true,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("failed");
  });

  /** @scenario A scorer named like an object property is an ordinary scorer */
  it("reads a scorer called constructor like any other", () => {
    const column = columnOf({
      id: "a",
      run: runOf({ evaluators: { constructor: { name: "constructor", passed: 0.5 } } }),
    });
    expect(column.scores["passRate:constructor"]?.value).toBe(50);
    expect(column.scores["toString"]).toBeUndefined();
  });

  it("reads a pass/fail evaluator as its pass rate only, not also as an average score", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        evaluators: {
          c: { name: "correct", passed: 0.8 },
          s: { name: "similarity", score: 0.4 },
        },
      }),
    });
    expect(Object.keys(column.scores).toSorted()).toEqual(["passRate:correct", "score:similarity"]);
  });

  it("reads cost, latency and cells of the finished run", () => {
    const column = columnOf({ id: "a", run: runOf({ items: 120, cost: 1.4, latency: 700 }) });
    expect(column.cells).toBe(120);
    expect(column.costUsd).toBeCloseTo(1.5);
    expect(column.latencyMs).toBe(700);
    expect(column.plain).toBe(true);
    expect(column.complete).toBe(true);
  });

  it("leaves cost and latency out when the run reports none", () => {
    const run = runOf();
    delete run.summary.datasetCost;
    delete run.summary.evaluationsCost;
    delete run.summary.datasetAverageDuration;
    const column = columnOf({ id: "a", run });
    expect(column.costUsd).toBeUndefined();
    expect(column.latencyMs).toBeUndefined();
  });

  /** @scenario The noise test runs over the scored items */
  it("keeps the items each pass/fail scorer decided beside its value", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        items: 200,
        evaluators: {
          c: { name: "correct", passed: 0.8, decided: 180 },
          s: { name: "similarity", score: 0.4 },
        },
      }),
    });
    expect(column.scores["passRate:correct"]?.decided).toBe(180);
    expect(column.scores["score:similarity"]?.decided).toBeUndefined();
  });
});
