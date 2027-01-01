/** @see modules/evaluator/specs/retired-evaluators.feature */
import { AZURE_SAFETY_NOT_CONFIGURED_MESSAGE } from "@langwatch/evaluation-contract";
import { isRetiredEvaluatorType, LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  guardrailPassesWhenSkipped,
  guardrailPassesWhenUnrun,
} from "../evaluation-guardrail.rules.ts";

const LET_THROUGH = [
  "azure/content_safety",
  "azure/jailbreak",
  "azure/prompt_injection",
  "openai/moderation",
  "langevals/off_topic",
  "langevals/competitor_llm",
  "langevals/competitor_llm_function_call",
  "langevals/query_resolution",
  "langevals/sentiment",
  "langevals/similarity",
  "langevals/llm_answer_match",
  "ragas/bleu_score",
  "ragas/rouge_score",
];
const failed = { kind: "evaluator_error", cause: "evaluator_error" } as const;
const timedOut = { kind: "evaluator_timeout", cause: "evaluator_timeout" } as const;
const details = "No content to evaluate";

describe("a guardrail of a retired id that was not judged", () => {
  /** @scenario "With the new editor off a guardrail that was not judged answers as it did before" */
  it.each(LET_THROUGH)("lets %s through unless it timed out", (evaluatorType) => {
    expect(isRetiredEvaluatorType(evaluatorType)).toBe(true);
    expect(guardrailPassesWhenUnrun({ evaluatorType, ...failed })).toBe(true);
    expect(guardrailPassesWhenUnrun({ evaluatorType, ...timedOut })).toBe(false);
    expect(guardrailPassesWhenSkipped({ evaluatorType, details, failsClosed: false })).toBe(true);
    expect(guardrailPassesWhenSkipped({ evaluatorType, details, failsClosed: true })).toBe(false);
  });

  /** @scenario "With the new editor off a guardrail that was not judged answers as it did before" */
  it("never lets language detection through", () => {
    const evaluatorType = LANGUAGE_DETECTION;

    expect(guardrailPassesWhenUnrun({ evaluatorType, ...failed })).toBe(false);
    expect(guardrailPassesWhenSkipped({ evaluatorType, details, failsClosed: false })).toBe(false);
  });

  /** @scenario "A guardrail whose service was never set up still lets the text through" */
  it.each([false, true])("passes without its keys, the call failing closed: %s", (failsClosed) => {
    const skipped = { evaluatorType: "azure/jailbreak", failsClosed };

    expect(
      guardrailPassesWhenSkipped({ ...skipped, details: AZURE_SAFETY_NOT_CONFIGURED_MESSAGE }),
    ).toBe(true);
  });
});
