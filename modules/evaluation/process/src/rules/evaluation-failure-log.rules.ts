import {
  redactSecretFragments,
  scrubbedErrorText,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  evaluatorFailureLogFieldsOf,
  type EvaluatorFailureLogFields,
} from "@langwatch/evaluator-contract";

/** What an online evaluation's failure line carries: the evaluator, its upstream, the run. */
export type EvaluationFailureLog = EvaluatorFailureLogFields & {
  tenantId: string;
  evaluationId: string;
  traceId: string | undefined;
  error: string;
};

/** The fields every failure line of one online evaluation logs, its message redacted. */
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
    error: redactSecretFragments(error instanceof Error ? error.message : String(error)),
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

/** The caught error's stack with secrets and internal addresses taken out, for the log line. */
export function scrubbedStackOf(error: unknown): { stack?: string } {
  return error instanceof Error && error.stack ? { stack: scrubbedErrorText(error.stack) } : {};
}
