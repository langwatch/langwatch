/** @see modules/analytics/specs/evaluation-charts-match-results.feature */
import { describe, expect, it } from "vitest";

import { evaluatorCardsOf } from "../evaluator-cards.ts";

const option = (field: string) => ({ field, label: `[custom] ${field}` });

describe("given evaluators that are no monitor", () => {
  describe("when their cards are built from what their results carry", () => {
    /** @scenario "An evaluator that is no monitor draws the chart its results carry" */
    it("draws verdicts, then scores, and labels for one with neither", () => {
      const cards = evaluatorCardsOf({
        monitors: [],
        evaluators: [option("verdicts"), option("scores"), option("failed_only")],
        withVerdicts: [option("verdicts")],
        withScores: [option("scores")],
      });

      expect(cards.map((card) => [card.id, card.chart])).toEqual([
        ["verdicts", "verdict"],
        ["scores", "score"],
        ["failed_only", "label"],
      ]);
    });
  });
});
