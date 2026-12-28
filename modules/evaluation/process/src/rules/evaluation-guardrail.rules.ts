/**
 * What a guardrail answers when its evaluator gave no verdict.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { deriveEvaluatorResultCause } from "@langwatch/evaluation-contract";
import { isExactCheckType, type SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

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
