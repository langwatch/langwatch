/** @see modules/analytics/specs/evaluation-charts-match-results.feature */
import { describe, expect, it } from "vitest";

import { evaluatorCardsOf } from "../evaluator-cards.ts";

const option = (field: string) => ({ field, label: `[custom] ${field}` });

describe("given a monitor at the thread level and a monitor at the trace level", () => {
  describe("when the Evaluators tab builds their cards", () => {
    /** @scenario "The Evaluators tab asks a conversation-level monitor's cards for its latest results" */
    it("counts the latest result per conversation only on the thread-level monitor", () => {
      const monitor = { name: "Judge", checkType: "langevals/llm_boolean", enabled: true };
      const cards = evaluatorCardsOf({
        monitors: [
          { ...monitor, id: "conversation", level: "thread" },
          { ...monitor, id: "trace", level: "trace" },
        ],
        evaluators: [option("sdk")],
        withVerdicts: [option("sdk")],
        withScores: [],
      });

      expect(cards.map((card) => [card.id, card.latestPerConversation])).toEqual([
        ["conversation", true],
        ["trace", false],
        ["sdk", false],
      ]);
    });
  });
});

describe("given monitors that run an agent judge", () => {
  describe("when the Evaluators tab builds their cards", () => {
    /** @scenario "An agent judge draws the chart of its result" */
    it("draws verdicts, scores or labels by the result its settings name", () => {
      const monitor = { name: "Truth", checkType: "langwatch/agent_judge", enabled: true };
      const saved = (resultType: string) => ({ config: { settings: { resultType } } });
      const cards = evaluatorCardsOf({
        monitors: [
          { ...monitor, id: "passes", evaluator: saved("pass_fail") },
          { ...monitor, id: "scores", evaluator: saved("score"), parameters: {} },
          { ...monitor, id: "sorts", evaluator: null, parameters: { resultType: "category" } },
        ],
        evaluators: [],
        withVerdicts: [],
        withScores: [],
      });

      expect(cards.map((card) => [card.id, card.chart])).toEqual([
        ["passes", "verdict"],
        ["scores", "score"],
        ["sorts", "label"],
      ]);
    });
  });
});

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
