/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import { normaliseResultsView, visibleRowIndices } from "../results-view-order.ts";
import { summariseResults } from "../results-view-verdict.ts";
import { DEFAULT_RESULTS_VIEW, type ResultsView } from "../results-view.ts";
import {
  evaluators,
  failed,
  passed,
  resultsOf,
  target,
  targets,
  viewOf,
} from "./results-view.test-helpers.ts";

describe("given workbench run results to order", () => {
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
});
