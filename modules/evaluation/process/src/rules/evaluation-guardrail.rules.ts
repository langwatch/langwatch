/**
 * What a guardrail answers when its evaluator gave no verdict.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { deriveEvaluatorResultCause } from "@langwatch/evaluation-contract";
import {
  isExactCheckType,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

/** Privacy checks the API never passes unchecked: an unread PII text is not let through. */
const FAIL_CLOSED_GUARDRAILS: ReadonlySet<string> = new Set([PII_DETECTION_EVALUATOR]);

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block the caller's traffic; one that ran out of time does not, and neither does PII
 * detection (ADR-213, v4).
 */
export function guardrailPassesWhenUnrun({
  evaluatorType,
  kind,
}: {
  evaluatorType: string;
  /** Why the evaluator gave no verdict. */
  kind: string;
}): boolean {
  return kind !== "evaluator_timeout" && !FAIL_CLOSED_GUARDRAILS.has(evaluatorType);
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
