/**
 * What a guardrail answers when its evaluator gave no verdict.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  deriveEvaluatorResultCause,
  type EvaluatorFailureCause,
} from "@langwatch/evaluation-contract";
import {
  isExactCheckType,
  isRetiredEvaluatorType,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

const NEVER_PASSES: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_busy",
  "evaluator_cannot_run",
]);

/**
 * Whether a guardrail whose evaluator errored answers `passed: true`. Most do, so a judge outage
 * does not block traffic. One that ran out of time, found no free slot (ADR-282) or cannot run on
 * this server (ADR-292) does not, nor do PII detection (ADR-213) and a retired id (ADR-286).
 */
export function guardrailPassesWhenUnrun({
  evaluatorType,
  kind,
  cause,
}: {
  evaluatorType: string;
  /** Why the evaluator gave no verdict. */
  kind: string;
  cause: EvaluatorFailureCause;
}): boolean {
  if (kind === "evaluator_timeout" || NEVER_PASSES.has(cause)) return false;
  return evaluatorType !== PII_DETECTION_EVALUATOR && !isRetiredEvaluatorType(evaluatorType);
}

/** Why an OpenAI moderation check judges nothing where it had no key to run on (ADR-288). */
export const OPENAI_MODERATION_NOT_SET_UP =
  'Skipped: OpenAI Moderation was never set up here. Create an evaluator from the "Harmful content" template instead.';
const NEVER_SET_UP: ReadonlySet<string> = new Set([
  AZURE_SAFETY_NOT_CONFIGURED_MESSAGE,
  OPENAI_MODERATION_NOT_SET_UP,
]);

/** What a judge says of a call that sent no text: an LLM judge's words, then a decision model's. */
const NO_TEXT_SENT: ReadonlySet<string> = new Set([
  "No content to evaluate",
  "Instant Evals skipped this evaluation: nothing_to_judge",
]);

/**
 * Whether a guardrail whose evaluator skipped passes. PII detection skips only when unpaid or
 * without a model, and a retired id never blocked where its service was not set up (ADR-288) or,
 * unless the call fails closed, no text was sent. Any other skip of a retired id does not pass.
 */
export function guardrailPassesWhenSkipped({
  evaluatorType,
  details,
  failsClosed,
}: {
  evaluatorType: string;
  /** Why it skipped. */
  details: string | null | undefined;
  /** Whether the call passes only content its evaluator judged (ADR-282). */
  failsClosed: boolean;
}): boolean {
  if (evaluatorType === PII_DETECTION_EVALUATOR) return true;
  if (isRetiredEvaluatorType(evaluatorType)) {
    const reason = details ?? "";
    return NEVER_SET_UP.has(reason) || (!failsClosed && NO_TEXT_SENT.has(reason));
  }
  return !failsClosed;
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
