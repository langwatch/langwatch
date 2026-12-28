/**
 * What a guardrail answers when its evaluator gave no verdict.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  deriveEvaluatorResultCause,
} from "@langwatch/evaluation-contract";
import {
  isExactCheckType,
  isRetiredEvaluatorType,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

/** Why an OpenAI moderation check judges nothing where it had no key to run on (ADR-288). */
export const OPENAI_MODERATION_NOT_SET_UP =
  'Skipped: OpenAI Moderation was never set up here. Create an evaluator from the "Harmful content" template instead.';
const NEVER_SET_UP: ReadonlySet<string> = new Set([
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  OPENAI_MODERATION_NOT_SET_UP,
]);

/**
 * Whether a guardrail whose evaluator skipped passes. PII detection skips only when it is not paid
 * for, and a retired id whose service was never set up never blocked anything (ADR-288): both let
 * the text through. Any other skip judged nothing, so it does not pass (ADR-282).
 */
export function guardrailPassesWhenSkipped({
  evaluatorType,
  details,
}: {
  evaluatorType: string;
  /** Why it skipped. */
  details: string | null | undefined;
}): boolean {
  if (evaluatorType === PII_DETECTION_EVALUATOR) return true;
  return isRetiredEvaluatorType(evaluatorType) && NEVER_SET_UP.has(details ?? "");
}

/** Whether an exact check was stopped at its time limit: the same texts take as long again. */
export function exactCheckTimedOut({
  evaluatorType,
  result,
}: {
  evaluatorType: string;
  result: SingleEvaluationResult;
}): boolean {
  return (
    isExactCheckType(evaluatorType) &&
    result.status === "error" &&
    deriveEvaluatorResultCause(result) === "evaluator_timeout"
  );
}

/** Whether a run's code found no free slot, so the same call can pass later. */
export function codeGotNoTurn(result: SingleEvaluationResult): boolean {
  return result.status === "error" && deriveEvaluatorResultCause(result) === "evaluator_busy";
}

/** Whether an exact check threw because it found no room or no answer in time (ADR-287). */
export function exactCheckGotNoAnswer({
  evaluatorType,
  error,
}: {
  evaluatorType: string;
  error: unknown;
}): boolean {
  if (!isExactCheckType(evaluatorType) || !HandledError.isHandled(error)) return false;
  return error.retryable === true || error.meta.timeoutMs !== undefined;
}
