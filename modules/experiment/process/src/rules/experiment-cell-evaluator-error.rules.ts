import {
  evaluatorResultErrorTextOf,
  holdsKeyText,
  redactSecretFragments,
} from "@langwatch/evaluation-contract";
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { withholdWhere } from "@langwatch/observability";

/** An evaluator's error stays an evaluator's (ARCHITECTURE §9), as evaluatorErrorResult has it. */
export function keptAsEvaluatorError(event: EvaluationV3Event): EvaluationV3Event {
  if (event.type !== "error" || !event.evaluatorId) return event;
  if (event.rowIndex === undefined || !event.targetId) return event;

  return {
    type: "evaluator_result",
    rowIndex: event.rowIndex,
    targetId: event.targetId,
    evaluatorId: event.evaluatorId,
    result: {
      status: "error",
      error_type: "EvaluatorError",
      details: event.message,
      traceback: [],
      ...(event.domainError ? { domainError: event.domainError } : {}),
    },
  };
}

/** An event with no key text in an error it carries, as the cell streams and records it. */
export function withSafeErrorText(event: EvaluationV3Event): EvaluationV3Event {
  if (event.type === "error") return { ...event, message: redactSecretFragments(event.message) };
  if (event.type !== "evaluator_result" || event.result.status !== "error") return event;

  return {
    ...event,
    result: { ...event.result, details: evaluatorResultErrorTextOf(event.result) },
  };
}

/** What a log line holds about a cell, or one of its evaluators, that failed: no key text. */
export function cellFailureLogOf({
  error,
  evaluatorId,
  cell,
}: {
  error: unknown;
  evaluatorId?: string;
  cell: { rowIndex: number; targetId: string };
}): Record<string, unknown> {
  return {
    error: withholdWhere({ error, holds: holdsKeyText }),
    ...(evaluatorId === undefined ? {} : { evaluatorId }),
    rowIndex: cell.rowIndex,
    targetId: cell.targetId,
  };
}
