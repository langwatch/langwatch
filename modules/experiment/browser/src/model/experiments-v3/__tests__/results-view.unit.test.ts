/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import {
  countRowsByVerdict,
  DEFAULT_RESULTS_VIEW,
  failedRowIndices,
  normaliseResultsView,
  rowVerdict,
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
  partial: Partial<Pick<EvaluationResults, "errors" | "evaluatorResults">>,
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
      const results = resultsOf({ evaluatorResults: { judge: { judge: [failed()] } } });
      expect(rowVerdict({ rowIndex: 0, targets: [evaluatorTarget], evaluators: [], results })).toBe(
        "failed",
      );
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
      expect(countRowsByVerdict(args).all).toBe(2);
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
    it("falls back to all rows with no sort", () => {
      const normalise = (view: ResultsView) => normaliseResultsView({ view, targets, evaluators });
      expect(normalise(viewOf({ status: "failed", targetId: "gone" }))).toEqual(
        DEFAULT_RESULTS_VIEW,
      );
      expect(normalise(viewOf({ status: "failed", evaluatorId: "gone" }))).toEqual(
        DEFAULT_RESULTS_VIEW,
      );
      expect(
        normalise(viewOf({ sort: { type: "score", evaluatorId: "gone", direction: "asc" } })),
      ).toEqual(DEFAULT_RESULTS_VIEW);
      const kept = viewOf({ status: "failed", targetId: "a" });
      expect(normalise(kept)).toBe(kept);
    });
  });
});
