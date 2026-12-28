/**
 * An LLM judge run for a caller (the evaluate API, a guardrail, an SDK) rather than for a monitor:
 * which engine it names, the fields it sent, and the result fields its callers parse.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  type EvaluatorEngineReading,
  judgeTextsOf,
  promptVariablesOf,
  readEvaluatorEngine,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { JudgeTokensResult } from "./evaluation-judge-tokens.rules.ts";

/** The engine a call runs, read from its evaluator type and settings as an online run reads it. */
export function callEngineReadingOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Record<string, unknown> | undefined;
}): EvaluatorEngineReading {
  return readEvaluatorEngine({
    type: "evaluator",
    config: { evaluatorType, settings: settings ?? {} },
    isDecisionModel: isDecisionModelId,
  });
}

/** Whether a judge's text names the expected output, which langevals would not send it. */
export function namesExpectedOutput(settings: Record<string, unknown> | undefined): boolean {
  return judgeTextsOf(settings).some((text) => promptVariablesOf(text).includes("expected_output"));
}

/** The fields the caller sent: a conversation it left out arrives as an empty list, not absent. */
export function sentFieldsOf(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(
      ([name, value]) => value !== undefined && !(name === "conversation" && value === "[]"),
    ),
  );
}

/** The judge's result as langevals answers it: every verdict field present, and no token counts. */
export function callResultOf(judged: JudgeTokensResult): SingleEvaluationResult {
  if (judged.status !== "processed") return judged;
  const { score, passed, label, details, cost } = judged;
  return {
    status: "processed",
    score: score ?? null,
    passed: passed ?? null,
    label: label ?? null,
    details: details ?? null,
    cost: cost?.amount ? { currency: cost.currency, amount: cost.amount } : null,
  };
}
