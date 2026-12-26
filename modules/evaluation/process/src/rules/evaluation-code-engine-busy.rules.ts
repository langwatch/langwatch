import {
  deriveEvaluatorResultCause,
  EvaluatorExecutionError,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";

/** How long a run whose code got no turn in the sandbox waits before each further try. */
const BUSY_RETRY_AFTER_MS = 5_000;

/** Throws the retryable refusal for code that never started, as too many runs were in progress. */
export function throwIfCodeEngineBusy({
  result,
  evaluatorType,
}: {
  result: SingleEvaluationResult;
  evaluatorType: string;
}): void {
  if (result.status !== "error" || deriveEvaluatorResultCause(result) !== "evaluator_busy") return;
  throw new EvaluatorExecutionError(result.details, {
    meta: { evaluatorType, retryAfterMs: BUSY_RETRY_AFTER_MS, retryBacksOff: false },
    httpStatus: 503,
    retryable: true,
  });
}
