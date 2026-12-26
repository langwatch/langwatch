import { type ExecuteEvaluationCommandData, holdsKeyText } from "@langwatch/evaluation-contract";
import {
  evaluatorFailureLogFieldsOf,
  type EvaluatorFailureLogFields,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import { withholdWhere } from "@langwatch/observability";

/** What an online evaluation's failure line carries: the evaluator, its upstream, the run. */
export type EvaluationFailureLog = EvaluatorFailureLogFields & {
  tenantId: string;
  evaluationId: string;
  traceId: string | undefined;
  /** The error itself: the logger states one that quotes a customer or a key by its facts. */
  error: unknown;
};

/** The fields every failure line of one online evaluation logs. */
export function evaluationFailureLogOf({
  data,
  error,
  engine,
}: {
  data: ExecuteEvaluationCommandData;
  error: unknown;
  engine: { kind: string } | null | undefined;
}): EvaluationFailureLog {
  return {
    ...evaluatorFailureLogFieldsOf({
      error,
      projectId: data.tenantId,
      evaluatorId: data.evaluatorId,
      evaluatorType: data.evaluatorType,
      engine,
    }),
    tenantId: data.tenantId,
    evaluationId: data.evaluationId,
    traceId: data.traceId,
    error: withholdWhere({ error, holds: holdsKeyText }),
  };
}

/**
 * A refusal of the project's own setup (no provider, no PII model plan): every trace fails the
 * same way until someone fixes it, so it is an error the user sees and that can pause the
 * monitor, never a silent skip. Spec: modules/evaluation/specs/evaluator-error-taxonomy.feature
 */
const SETUP_FAILURE_CODES: ReadonlySet<string> = new Set([
  "evaluator_config_error",
  "model_not_configured",
  "model_provider_disabled",
  "model_provider_unavailable",
  "pii_model_plan_required",
]);

export function isSetupFailure(error: { code: string }): boolean {
  return SETUP_FAILURE_CODES.has(error.code);
}

/** A refusal the customer clears by a change of their own; no later attempt would. */
export function isCustomerFixable(error: unknown): error is HandledError {
  return HandledError.isHandled(error) && error.fault === "customer" && !error.retryable;
}

/**
 * A refusal that a later attempt clears: an evaluator service or judge provider that is not up,
 * or a run key whose grants the authz projection has not landed yet.
 */
export function isRetriedLater(error: HandledError): boolean {
  if (!error.retryable) return false;
  return error.code === "evaluator_execution_error" || error.code === "authz_grant_not_confirmed";
}
