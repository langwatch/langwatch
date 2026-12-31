/**
 * The cause a failed or skipped run is stored with, set by the place that failed. Message text is
 * read only for langevals and provider errors.
 * Spec: modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
import {
  parseEvaluatorFailureCause,
  deriveEvaluatorResultCause,
  deriveStoredFailureCause,
  type EvaluatorFailure,
  evaluatorFailureOf,
  type EvaluationExecutionResult,
  type EvaluationResultColumns,
  type EvaluatorFailureCause,
} from "@langwatch/evaluation-contract";
import {
  evaluatorEngineNameOf,
  type Money,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";

import { decisionReasonFieldOf } from "./evaluation-decision-questions.rules.ts";

/**
 * An evaluator's result with the cause or skip code its judge named beside the sentence, and what
 * a paid call cost when it gave no verdict.
 */
export type CausedEvaluationResult = SingleEvaluationResult & {
  reason?: string | undefined;
  cost?: Money | null | undefined;
};

/** The refusals whose code alone names the cause. */
const CAUSE_OF_CODE: ReadonlyMap<string, EvaluatorFailureCause> = new Map([
  ["model_not_configured", "evaluator_model_disabled"],
  ["model_provider_disabled", "evaluator_model_disabled"],
  ["model_provider_unavailable", "evaluator_model_disabled"],
  ["evaluator_input_too_large", "evaluator_input_too_large"],
  ["evaluator_missing_field", "evaluator_missing_field"],
  ["evaluator_not_found", "evaluator_not_found"],
  ["trace_not_evaluatable", "evaluator_trace_not_evaluatable"],
]);

/** The engines that answer the customer's own errors, so what they throw is our side failing. */
const CUSTOMER_ENGINES: ReadonlySet<string> = new Set(["code", "workflow"]);

function deriveConfigCause(meta: Record<string, unknown>): EvaluatorFailureCause | undefined {
  if (meta.reason === "model_not_enabled") return "evaluator_model_disabled";
  return typeof meta.field === "string" ? "evaluator_missing_field" : undefined;
}

/**
 * The cause a thrown failure names by its code or engine; undefined when only its text can. A
 * handled refusal is our own words even from a customer's engine, such as one that is not up.
 */
export function deriveThrownFailureCause({
  error,
  engine,
  evaluatorType,
}: {
  error: unknown;
  engine: { kind: string } | null | undefined;
  evaluatorType: string;
}): EvaluatorFailureCause | undefined {
  if (HandledError.isHandled(error)) {
    const named =
      error.code === "evaluator_config_error"
        ? deriveConfigCause(error.meta)
        : CAUSE_OF_CODE.get(error.code);
    return named;
  }
  return CUSTOMER_ENGINES.has(evaluatorEngineNameOf({ engine, evaluatorType }))
    ? "evaluator_internal_error"
    : undefined;
}

/** The causes a provider's 5xx overrides: its text names no cause, or reads as our own failure. */
const UNNAMED_BY_PROVIDER: ReadonlySet<EvaluatorFailureCause> = new Set([
  "evaluator_error",
  "evaluator_internal_error",
]);

/**
 * Why a model call failed, from its text. A 5xx the provider answered is the provider's failure
 * unless the text says more; without that status, a 500's text stays ours.
 */
export function modelCallFailureOf({
  message,
  providerStatus,
}: {
  message: string;
  providerStatus?: number | undefined;
}): EvaluatorFailure {
  const failure = evaluatorFailureOf(message);
  const isProviders = providerStatus !== undefined && providerStatus >= 500;
  return isProviders && UNNAMED_BY_PROVIDER.has(failure.cause)
    ? evaluatorFailureOf(message, { cause: "evaluator_provider_unavailable" })
    : failure;
}

/** The cause a thrown failure is stored with: named where it was thrown, or read from its text. */
export function deriveStoredThrownCause(
  thrown: Parameters<typeof deriveThrownFailureCause>[0],
): EvaluatorFailureCause | undefined {
  const { error } = thrown;
  return deriveStoredFailureCause({
    details: error instanceof Error ? error.message : String(error),
    cause: deriveThrownFailureCause(thrown),
  });
}

/** The columns with why the run failed or skipped, stored even where no column is recorded. */
export function columnsFieldOf({
  columns,
  reason,
}: {
  columns: EvaluationResultColumns | undefined;
  reason: string | undefined;
}): { columns?: EvaluationResultColumns } {
  if (reason === undefined) return columns ? { columns } : {};
  return { columns: { ...columns, reason } };
}

/** The columns of a run that answered: a skip keeps its code, an error its cause. */
export function resultColumnsFieldOf({
  columns,
  result,
  error,
}: {
  columns: EvaluationResultColumns | undefined;
  result: EvaluationExecutionResult;
  error: string | undefined;
}): { columns?: EvaluationResultColumns } {
  if (result.status === "processed") return columnsFieldOf({ columns, reason: undefined });
  const reason =
    result.status === "error"
      ? deriveStoredFailureCause({
          details: error,
          cause: parseEvaluatorFailureCause(result.reason),
        })
      : result.reason;
  return columnsFieldOf({ columns, reason });
}

/** What a result stores as its `Reason`: a judge's reason code, an error's cause, a skip's code. */
export function resultReasonFieldOf(result: SingleEvaluationResult): { reason?: string } {
  if (result.status === "processed") return decisionReasonFieldOf(result);
  const reason =
    result.status === "error"
      ? deriveStoredFailureCause({
          details: result.details,
          cause: deriveEvaluatorResultCause(result),
        })
      : (result as CausedEvaluationResult).reason;
  return reason === undefined ? {} : { reason };
}
