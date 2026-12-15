/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_RESULTS_VIEW,
  type ResultsView,
} from "../../../../model/experiments-v3/results-view.ts";
import { resultsViewSummary, scoreName } from "../results-view-control.tsx";

const summaryOf = ({
  view,
  shown = 2,
  targetName,
  hasManyTargets,
}: {
  view: Partial<ResultsView>;
  shown?: number;
  targetName?: string;
  hasManyTargets?: boolean;
}) =>
  resultsViewSummary({
    api: {
      view: { ...DEFAULT_RESULTS_VIEW, ...view },
      visibleRows: Array.from({ length: shown }, (_, i) => i),
      rowCount: 10,
    },
    evaluatorName: (id) => (id === "e1" ? "Exact match" : id),
    targetName,
    hasManyTargets,
  });

describe("given a results view", () => {
  describe("when the summary is read", () => {
    /** @scenario "The trigger summary names the evaluator, target or sort in use" */
    it("names the evaluator, the target or the score sort that is applied", () => {
      expect(summaryOf({ view: { status: "failed", evaluatorId: "e1" } })).toBe(
        "Exact match failed · 2 of 10",
      );
      expect(
        summaryOf({
          view: { status: "failed", targetId: "t" },
          shown: 3,
          targetName: "GPT prompt",
        }),
      ).toBe("Failed on GPT prompt · 3 of 10");
      expect(summaryOf({ view: { status: "failed" }, hasManyTargets: true })).toBe(
        "Failed on any target · 2 of 10",
      );
      expect(summaryOf({ view: { targetId: "t" }, targetName: "Claude prompt" })).toBe(
        "Claude prompt · all 10",
      );
      expect(
        summaryOf({ view: { sort: { type: "score", evaluatorId: "e1", direction: "asc" } } }),
      ).toBe("Sorted by Exact match");
      expect(summaryOf({ view: { status: "failed" } })).toBe("Failed · 2 of 10");
      expect(
        summaryOf({
          view: { targetId: "t", sort: { type: "failures-first" } },
          targetName: "Claude prompt",
        }),
      ).toBe("Claude prompt · all 10 · failures first");
      expect(
        summaryOf({
          view: {
            status: "failed",
            sort: { type: "score", evaluatorId: "e1", direction: "asc" },
          },
        }),
      ).toBe("Failed · 2 of 10 · sorted by Exact match");
    });
  });
});

describe("given an evaluator name that already ends in score", () => {
  /** @scenario "Sort labels do not repeat the word score" */
  it("does not repeat the word", () => {
    expect(scoreName("LLM score")).toBe("LLM score");
    expect(scoreName("Exact match")).toBe("Exact match score");
  });
});
