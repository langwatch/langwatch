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

  /** @scenario A stopped run is never the finished one */
  it("skips a stopped run even when it carries a finish time", () => {
    const runs = [runOf({ n: 1 }), runOf({ n: 2, stoppedAndFinished: true })];
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs }),
      runs,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.runNumber).toBe(1);
    expect(column.newerRunNotFinished).toBe(true);
  });

  /** @scenario A pick made before the first run shows its run */
  it("reads the runs it was given when the list row still says no runs", () => {
    const runs = [runOf({ n: 1 })];
    const stale = { ...rowOf({ id: "a", runs }), runsSummary: { count: 0, latestRun: {} } };
    const column = compareColumnOf({
      experiment: stale as never,
      runs,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("ready");
  });

  /** @scenario A pick made before the first run shows its run */
  it("is loading while the runs of a row that lists some are on their way", () => {
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs: [runOf()] }),
      runs: undefined,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("loading");
  });

  /** @scenario A pick the list shows with no runs is not read */
  it("says no runs when the runs were skipped for a listed row with none", () => {
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs: [runOf()] }),
      runsSkipped: true,
      runs: undefined,
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("no-runs");
  });

  it("says no runs when the runs came back empty", () => {
    const empty = {
      ...rowOf({ id: "a", runs: [runOf()] }),
      runsSummary: { count: 0, latestRun: {} },
    };
    const column = compareColumnOf({
      experiment: empty as never,
      runs: [],
      failed: false,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("no-runs");
  });

  /** @scenario A failed setup read is a failure, not an unrecorded dataset */
  it("is a setup failure when the setup could not be read", () => {
    const runs = [runOf()];
    const column = compareColumnOf({
      experiment: rowOf({ id: "a", runs }),
      runs,
      failed: false,
      setupFailed: true,
      dataset: NO_DATASET,
    });
    expect(column.state).toBe("setup-failed");
  });

  /** @scenario Two scorers with one name are never merged */
  it("keeps two same-named scorers of one run apart and marks them ambiguous", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        evaluators: {
          p: { name: "quality", passed: 0.9 },
          q: { name: "quality", passed: 0.5 },
        },
      }),
    });
    expect(Object.keys(column.scores)).toHaveLength(2);
    expect(Object.values(column.scores).every((score) => score.ambiguous)).toBe(true);
    expect(
      Object.values(column.scores)
        .map((score) => score.value)
        .toSorted((a, b) => a - b),
    ).toEqual([50, 90]);
  });

  it("leaves a scorer with a unique name unmarked", () => {
    const column = columnOf({ id: "a", run: runOf() });
    expect(Object.values(column.scores).some((score) => score.ambiguous)).toBe(false);
  });

  /** @scenario A column says when fewer items were scored than run */
  it("notes the items its own scorers decided when fewer than ran", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        items: 20,
        evaluators: { c: { name: "correct", passed: 0.6, decided: 5 } },
      }),
    });
    expect(column.scoredNote).toBe("5 of 20 items scored");
    expect(column.nothingScored).toBe(false);
  });

  it("keeps the note true by taking the lowest count when its scorers differ", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        items: 20,
        evaluators: {
          c: { name: "correct", passed: 0.6, decided: 15 },
          d: { name: "polite", passed: 0.6, decided: 12 },
        },
      }),
    });
    expect(column.scoredNote).toBe("12 of 20 items scored");
  });

  it("has no note when every item was scored", () => {
    expect(columnOf({ id: "a", run: runOf() }).scoredNote).toBeUndefined();
  });

  /** @scenario A run with several targets or repeats carries no scored note */
  it("has no scored note for a run with several targets, where a cell is not an item", () => {
    const column = columnOf({
      id: "a",
      run: runOf({
        items: 20,
        targets: 2,
        evaluators: { c: { name: "correct", passed: 0.6, decided: 5 } },
      }),
    });
    expect(column.scoredNote).toBeUndefined();
  });

  it("says nothing was scored for a finished run with no scores, never that items errored", () => {
    const column = columnOf({ id: "a", run: runOf({ evaluators: {} }) });
    expect(column.nothingScored).toBe(true);
    expect(column.scoredNote).toBe("Nothing was scored");
    expect(column.scoredNote).not.toMatch(/error/i);
  });
});
