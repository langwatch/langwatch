/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import { normaliseResultsView, visibleRowIndices } from "../results-view-order.ts";
import { failedRowIndices, rowVerdict, summariseResults } from "../results-view-verdict.ts";
import { DEFAULT_RESULTS_VIEW, gradedKeys, gradedKeysOfTarget } from "../results-view.ts";
import type { TargetConfig } from "../types.ts";
import {
  evaluator,
  evaluators,
  failed,
  passed,
  resultsOf,
  target,
  targets,
  verdictOf,
  viewOf,
} from "./results-view.test-helpers.ts";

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

  describe("when an evaluator only gives a score", () => {
    const score = { status: "processed", score: 0.8 };
    const verdictWith = (e1: unknown, e2: unknown) =>
      verdictOf(resultsOf({ evaluatorResults: { a: { e1: [e1], e2: [e2] } } }), 0, {
        targetId: "a",
      });

    /** @scenario "A score without a pass or fail neither passes nor blocks a row" */
    it("reads a pass beside a score or a skip as passed, and a score alone as neither", () => {
      expect(verdictWith(passed(), score)).toBe("passed");
      expect(verdictWith(passed(), { status: "skipped" })).toBe("passed");
      expect(verdictWith(score, score)).toBe("neither");
      expect(verdictWith(failed(), score)).toBe("failed");
      expect(verdictWith(passed(), undefined)).toBe("neither");
    });

    it("counts a pass beside a score as passed in the totals", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [passed()], e2: [score] } },
      });
      const summary = summariseResults({ targets, evaluators, results, rowCount: 1 });
      expect(summary.counts.passed).toBe(1);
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

  describe("when only one target has scores for an evaluator", () => {
    /** @scenario "A score sort is only offered for a target that has scores" */
    it("reports the scored evaluators per target", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [passed()] }, b: { e1: [passed(0.4)] } },
      });
      const summary = summariseResults({ targets, evaluators, results, rowCount: 1 });
      expect([...summary.scoredEvaluatorIds]).toEqual(["e1"]);
      expect([...(summary.scoredByTarget.a ?? [])]).toEqual([]);
      expect([...(summary.scoredByTarget.b ?? [])]).toEqual(["e1"]);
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
});
