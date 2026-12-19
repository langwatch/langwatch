import {
  redactSecretFragments,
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
