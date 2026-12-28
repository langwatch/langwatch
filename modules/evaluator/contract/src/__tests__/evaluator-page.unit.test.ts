/** @see modules/evaluator/specs/evaluator-page.feature */
import { describe, expect, it } from "vitest";

import { hasEvaluatorPage } from "../evaluators.ts";

describe("hasEvaluatorPage", () => {
  /** @scenario "An evaluator the page can write opens its page" */
  it.each([
    "langevals/llm_boolean",
    "langevals/llm_score",
    "langevals/llm_category",
    "presidio/pii_detection",
    "langwatch/query",
    "langwatch/topic_clustering",
  ])("has a page for %s", (evaluatorType) => {
    expect(hasEvaluatorPage({ type: "evaluator", config: { evaluatorType } })).toBe(true);
  });

  /** @scenario "An evaluator the page can write opens its page" */
  it("has a page for code, whatever its config holds", () => {
    expect(hasEvaluatorPage({ type: "code", config: null })).toBe(true);
  });

  /** @scenario "A ready-made evaluator opens in the drawer" */
  it.each([
    { type: "evaluator", config: { evaluatorType: "ragas/faithfulness" } },
    { type: "evaluator", config: null },
    { type: "workflow", config: {} },
  ])("has none for $type with $config", (evaluator) => {
    expect(hasEvaluatorPage(evaluator)).toBe(false);
  });
});
