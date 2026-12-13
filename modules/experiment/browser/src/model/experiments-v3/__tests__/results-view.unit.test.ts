/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_RESULTS_VIEW,
  failedRowIndices,
  gradedKeys,
  gradedKeysOfTarget,
  normaliseResultsView,
  rerunOutcomeOf,
  rowVerdict,
  summariseResults,
  visibleRowIndices,
  type ResultsView,
} from "../results-view.ts";
import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "../types.ts";

const target = (id: string, type: TargetConfig["type"] = "prompt"): TargetConfig => ({
  id,
  type,
  inputs: [],
  outputs: [],
  mappings: {},
});
const evaluator = (id: string): EvaluatorConfig => ({
  id,
  evaluatorType: "langevals/exact_match",
  inputs: [],
  mappings: {},
});

const passed = (score?: number) => ({ status: "processed", passed: true, score });
const failed = (score?: number) => ({ status: "processed", passed: false, score });

const resultsOf = (
  partial: Partial<Pick<EvaluationResults, "targetOutputs" | "errors" | "evaluatorResults">>,
): EvaluationResults => ({
  status: "idle",
  targetOutputs: { a: ["x"] },
  targetMetadata: {},
  errors: {},
  evaluatorResults: {},
  ...partial,
});

const targets = [target("a"), target("b")];
const evaluators = [evaluator("e1"), evaluator("e2")];
const verdictOf = (results: EvaluationResults, rowIndex = 0, scope = {}) =>
  rowVerdict({ rowIndex, targets, evaluators, results, ...scope });
const viewOf = (view: Partial<ResultsView>): ResultsView => ({ ...DEFAULT_RESULTS_VIEW, ...view });

describe("given workbench run results", () => {
  describe("when an evaluator failed on a row", () => {
    /** @scenario "A row with a failed evaluator counts as failed" */
    it("counts the row as failed even when another evaluator passed", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [passed()], e2: [failed()] } },
      });
      expect(verdictOf(results)).toBe("failed");
    });
  });

  describe("when an evaluator errored on a row", () => {
    /** @scenario "A row whose evaluator errored counts as failed" */
    it("counts the row as failed", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [{ status: "error", details: "boom" }] } },
      });
      expect(verdictOf(results)).toBe("failed");
    });
  });

  describe("when a target errored on a row", () => {
    /** @scenario "A row whose target errored counts as failed" */
    it("counts the row as failed", () => {
      expect(verdictOf(resultsOf({ errors: { a: ["timeout"] } }))).toBe("failed");
    });
  });

  describe("when only some evaluators have passed", () => {
    /** @scenario "A row counts as passed only when every evaluator that ran passed" */
    it("is passed only once nothing is pending", () => {
      const partial = resultsOf({ evaluatorResults: { a: { e1: [passed()] } } });
      const full = resultsOf({ evaluatorResults: { a: { e1: [passed()], e2: [passed()] } } });
      expect(verdictOf(partial, 0, { targetId: "a" })).toBe("neither");
      expect(verdictOf(full, 0, { targetId: "a" })).toBe("passed");
    });
  });

  describe("when rows were not run, are running or only skipped", () => {
    /** @scenario "Rows not run, still running or only skipped are neither passed nor failed" */
    it("is neither passed nor failed", () => {
      const results = resultsOf({
        evaluatorResults: {
          a: { e1: [undefined, "running", { status: "skipped" }], e2: [] },
        },
      });
      expect([0, 1, 2].map((row) => verdictOf(results, row))).toEqual([
        "neither",
        "neither",
        "neither",
      ]);
    });
  });

  describe("when narrowed to one evaluator", () => {
    /** @scenario "The evaluator filter narrows failures to one evaluator" */
    it("only reads that evaluator", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [failed(), passed()], e2: [passed(), failed()] } },
      });
      const failedRows = (evaluatorId: string) =>
        failedRowIndices({ targets, evaluators, results, rowCount: 2, evaluatorId });
      expect(failedRows("e1")).toEqual([0]);
      expect(failedRows("e2")).toEqual([1]);
    });
  });

  describe("when narrowed to one target", () => {
    /** @scenario "The target filter only looks at the chosen target" */
    it("ignores the other target's failure", () => {
      const results = resultsOf({
        evaluatorResults: {
          a: { e1: [failed()], e2: [failed()] },
          b: { e1: [passed()], e2: [passed()] },
        },
      });
      expect(verdictOf(results, 0, { targetId: "b" })).toBe("passed");
      expect(verdictOf(results, 0, { targetId: "a" })).toBe("failed");
      expect(verdictOf(results, 0)).toBe("failed");
    });
  });

  describe("when a target is itself an evaluator", () => {
    /** @scenario "An evaluator-as-target result counts towards the row status" */
    it("reads its own result", () => {
      const evaluatorTarget = target("judge", "evaluator");
      const results = resultsOf({ targetOutputs: { judge: [failed(0.1), passed(0.9)] } });
      const args = { targets: [evaluatorTarget], evaluators: [], results };
      expect(rowVerdict({ rowIndex: 0, ...args })).toBe("failed");
      expect(rowVerdict({ rowIndex: 1, ...args })).toBe("passed");
      expect(failedRowIndices({ ...args, rowCount: 2 })).toEqual([0]);
    });

    /** @scenario "An evaluator target can be filtered on and sorted by its score" */
    it("tallies, scores and sorts the evaluator target like an evaluator", () => {
      const evaluatorTarget = target("judge", "evaluator");
      const results = resultsOf({
        targetOutputs: { judge: [failed(0.1), passed(0.9), failed(0.5)] },
      });
      const args = { targets: [evaluatorTarget], evaluators: [], results, rowCount: 3 };
      const summary = summariseResults(args);
      expect(summary.failedByEvaluator).toEqual({ judge: 2 });
      expect([...summary.scoredEvaluatorIds]).toEqual(["judge"]);
      const view = viewOf({ sort: { type: "score", evaluatorId: "judge", direction: "desc" } });
      expect(visibleRowIndices({ ...args, displayRowCount: 3, view })).toEqual([1, 2, 0]);
      expect(
        visibleRowIndices({
          ...args,
          displayRowCount: 3,
          view: viewOf({ status: "failed", evaluatorId: "judge" }),
        }),
      ).toEqual([0, 2]);
      expect(normaliseResultsView({ view, targets: [evaluatorTarget], evaluators: [] })).toBe(view);
    });
  });

  describe("when a filter or sort is active", () => {
    /** @scenario "The empty trailing row is never counted or shown when a filter is active" */
    it("hides the trailing rows and leaves them out of the counts", () => {
      const results = resultsOf({ evaluatorResults: { a: { e1: [failed(), passed()] } } });
      const args = { targets, evaluators, results, rowCount: 2, displayRowCount: 3 };
      expect(visibleRowIndices({ ...args, view: DEFAULT_RESULTS_VIEW })).toEqual([0, 1, 2]);
      expect(
        visibleRowIndices({
          ...args,
          view: viewOf({ status: "all", sort: { type: "failures-first" } }),
        }),
      ).toEqual([0, 1]);
      expect(visibleRowIndices({ ...args, view: viewOf({ status: "failed" }) })).toEqual([0]);
      expect(summariseResults(args).counts.all).toBe(2);
    });
  });

  describe("when sorting by an evaluator score", () => {
    /** @scenario "Sorting by evaluator score puts missing scores last and keeps dataset order for ties" */
    it("puts missing scores last and keeps ties in dataset order", () => {
      const results = resultsOf({
        evaluatorResults: {
          a: { e1: [passed(0.5), passed(), passed(0.9), passed(0.5)] },
        },
      });
      const args = { targets, evaluators, results, rowCount: 4, displayRowCount: 5 };
      const sorted = (direction: "asc" | "desc") =>
        visibleRowIndices({
          ...args,
          view: viewOf({ sort: { type: "score", evaluatorId: "e1", direction } }),
        });
      expect(sorted("desc")).toEqual([2, 0, 3, 1]);
      expect(sorted("asc")).toEqual([0, 3, 2, 1]);
    });
  });

  describe("when sorting failures first", () => {
    /** @scenario "Failures-first sort orders failed, then unscored, then passed rows" */
    it("orders failed, then unscored, then passed", () => {
      const results = resultsOf({
        evaluatorResults: {
          a: {
            e1: [passed(), undefined, failed(), passed(), failed()],
            e2: [passed(), undefined, undefined, passed(), undefined],
          },
        },
      });
      const rows = visibleRowIndices({
        targets,
        evaluators,
        results,
        rowCount: 5,
        displayRowCount: 6,
        view: viewOf({ sort: { type: "failures-first" } }),
      });
      expect(rows).toEqual([2, 4, 1, 0, 3]);
    });
  });

  describe("when the filter hides some failed rows", () => {
    /** @scenario "Rerun failed collects failed rows across the whole dataset, not just visible rows" */
    it("still collects the hidden failed rows", () => {
      const results = resultsOf({
        evaluatorResults: {
          a: { e1: [failed(), passed(), failed()], e2: [passed(), passed(), passed()] },
        },
      });
      const args = { targets, evaluators, results, rowCount: 3 };
      const shown = visibleRowIndices({
        ...args,
        displayRowCount: 4,
        view: viewOf({ status: "passed" }),
      });
      expect(shown).toEqual([1]);
      expect(failedRowIndices(args)).toEqual([0, 2]);
    });
  });

  describe("when the chosen target or evaluator was removed", () => {
    /** @scenario "A filter on a removed target or evaluator falls back to all rows" */
    it("falls back to all rows when only the removed part was set", () => {
      const normalise = (view: ResultsView) => normaliseResultsView({ view, targets, evaluators });
      expect(normalise(viewOf({ targetId: "gone" }))).toEqual(DEFAULT_RESULTS_VIEW);
      expect(normalise(viewOf({ evaluatorId: "gone" }))).toEqual(DEFAULT_RESULTS_VIEW);
      expect(
        normalise(viewOf({ sort: { type: "score", evaluatorId: "gone", direction: "asc" } })),
      ).toEqual(DEFAULT_RESULTS_VIEW);
      const kept = viewOf({ status: "failed", targetId: "a" });
      expect(normalise(kept)).toBe(kept);
    });

    it("keeps the valid parts of the view when one part is gone", () => {
      const normalise = (view: ResultsView) => normaliseResultsView({ view, targets, evaluators });
      expect(normalise(viewOf({ status: "failed", targetId: "gone" }))).toEqual(
        viewOf({ status: "failed" }),
      );
      expect(
        normalise(
          viewOf({
            status: "failed",
            sort: { type: "score", evaluatorId: "gone", direction: "asc" },
          }),
        ),
      ).toEqual(viewOf({ status: "failed" }));
    });

    it("drops an evaluator target's key when another target is chosen", () => {
      const judge = target("judge", "evaluator");
      const withEvaluatorTarget = [...targets, judge];
      const view = viewOf({ status: "failed", targetId: "a", evaluatorId: judge.id });
      expect(normaliseResultsView({ view, targets: withEvaluatorTarget, evaluators })).toEqual(
        viewOf({ status: "failed", targetId: "a" }),
      );
    });
  });

  describe("when the menu summary is worked out", () => {
    const results = resultsOf({
      errors: { b: [undefined, "timeout"] },
      evaluatorResults: {
        a: { e1: [passed(0.9), failed(0.1), passed(0.5)], e2: [passed(), passed(), failed()] },
        b: { e1: [passed(0.7), passed(0.8), passed(0.2)], e2: [passed(), passed(), passed()] },
      },
    });

    /** @scenario "The menu counts come from one pass over the results" */
    it("matches the single-row verdicts for the view, targets and evaluators", () => {
      const args = { targets, evaluators, results, rowCount: 3 };
      for (const scope of [
        {},
        { targetId: "a" },
        { evaluatorId: "e2" },
        { targetId: "b", evaluatorId: "e1" },
      ]) {
        const verdicts = [0, 1, 2].map((rowIndex) => rowVerdict({ ...args, ...scope, rowIndex }));
        expect(summariseResults({ ...args, ...scope }).counts).toEqual({
          all: 3,
          failed: verdicts.filter((v) => v === "failed").length,
          passed: verdicts.filter((v) => v === "passed").length,
        });
      }
      const summary = summariseResults(args);
      expect(summary.failedByTarget).toEqual({
        a: failedRowIndices({ ...args, targetId: "a" }).length,
        b: failedRowIndices({ ...args, targetId: "b" }).length,
      });
      expect(summary.failedByEvaluator).toEqual({
        e1: failedRowIndices({ ...args, evaluatorId: "e1" }).length,
        e2: failedRowIndices({ ...args, evaluatorId: "e2" }).length,
      });
    });

    /** @scenario "The model reports which evaluators produced a score" */
    it("reports only evaluators with a numeric score as scored", () => {
      const summary = summariseResults({ targets, evaluators, results, rowCount: 3 });
      expect([...summary.scoredEvaluatorIds]).toEqual(["e1"]);
    });
  });

  describe("when a large dataset is counted", () => {
    /** @scenario "Counting a large dataset gives the right totals" */
    it("summarises 2000 rows, 3 targets and 5 evaluators with the right totals", () => {
      const rowCount = 2000;
      const bigTargets = ["t1", "t2", "t3"].map((id) => target(id));
      const bigEvaluators = ["e1", "e2", "e3", "e4", "e5"].map((id) => evaluator(id));
      const column = (offset: number) =>
        Array.from({ length: rowCount }, (_, i) =>
          (i + offset) % 4 === 0 ? failed(0.2) : passed(0.8),
        );
      const big = resultsOf({
        evaluatorResults: Object.fromEntries(
          bigTargets.map((t, ti) => [
            t.id,
            Object.fromEntries(bigEvaluators.map((e, ei) => [e.id, column(ti + ei)])),
          ]),
        ),
      });
      const summary = summariseResults({
        targets: bigTargets,
        evaluators: bigEvaluators,
        results: big,
        rowCount,
      });
      expect(summary.counts.failed + summary.counts.passed).toBe(rowCount);
    });
  });

  describe("when a comparison judge is one of the targets", () => {
    const judge: TargetConfig = {
      ...target("judge", "evaluator"),
      comparison: {
        variants: ["a", "b"],
        hasGoldenAnswer: false,
        includeMetrics: [],
        randomizeOrder: false,
      },
    };
    const withJudge = [target("a"), judge];
    const results = resultsOf({
      errors: { judge: ["boom"] },
      evaluatorResults: { a: { e1: [passed()], e2: [passed()] } },
    });

    /** @scenario "A comparison judge is never counted as a failed target" */
    it("leaves the judge out of verdicts, counts, target tallies and graded keys", () => {
      const args = { targets: withJudge, evaluators, results, rowCount: 1 };
      expect(rowVerdict({ ...args, rowIndex: 0 })).toBe("passed");
      expect(failedRowIndices(args)).toEqual([]);
      const summary = summariseResults(args);
      expect(Object.keys(summary.failedByTarget)).toEqual(["a"]);
      expect(gradedKeys({ evaluators, targets: withJudge })).toEqual(["e1", "e2"]);
      expect(
        normaliseResultsView({
          view: viewOf({ targetId: "judge" }),
          targets: withJudge,
          evaluators,
        }),
      ).toEqual(DEFAULT_RESULTS_VIEW);
    });
  });

  describe("when the Show counts are read with an evaluator picked", () => {
    const results = resultsOf({
      evaluatorResults: {
        a: { e1: [failed(), passed(), passed()], e2: [passed(), failed(), failed()] },
      },
    });

    /** @scenario "The Show counts ignore the picked evaluator" */
    it("counts failed rows over every evaluator while the view counts one", () => {
      const summary = summariseResults({
        targets,
        evaluators,
        results,
        rowCount: 3,
        evaluatorId: "e1",
      });
      expect(summary.counts.failed).toBe(1);
      expect(summary.showCounts.failed).toBe(3);
    });

    /** @scenario "A target's menus offer only the results graded on it" */
    it("lists an evaluator target's own id only under that target", () => {
      const grader = target("g", "evaluator");
      expect(gradedKeysOfTarget({ target: target("a"), evaluators })).toEqual(["e1", "e2"]);
      expect(gradedKeysOfTarget({ target: grader, evaluators })).toEqual(["e1", "e2", "g"]);
    });
  });

  describe("when failed rows were rerun", () => {
    const outcome = (verdicts: unknown[]) =>
      rerunOutcomeOf({
        rows: verdicts.map((_, i) => i),
        targets: [target("a")],
        evaluators: [evaluator("e1")],
        results: resultsOf({ evaluatorResults: { a: { e1: verdicts } } }),
      });

    /** @scenario "Rerunning the failed rows says how many pass now" */
    it("says how many pass, how many still fail, and nothing without a verdict", () => {
      expect(outcome([passed(), failed(), failed()])).toEqual({
        title: "1 of 3 rerun rows now passes",
        description: "2 still fail.",
        type: "success",
      });
      expect(outcome([passed()])).toEqual({
        title: "1 of 1 rerun row now passes",
        description: undefined,
        type: "success",
      });
      expect(outcome([failed()])?.type).toBe("info");
      expect(outcome([undefined])).toBeUndefined();
    });
  });
});
