// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  EvaluationLifecycleCompletedEventData,
  EvaluationReportedEventData,
} from "@langwatch/evaluation-contract";

/**
 * A reported evaluation as the settled evaluation nurturing counts. Its project is the event's
 * tenant and its instant the event's, as evaluation's settled fact stated them.
 */
export function settledEvaluationOfReported({
  data,
  tenantId,
  occurredAt,
}: {
  data: Pick<EvaluationReportedEventData, "evaluationId" | "evaluatorType" | "score" | "passed">;
  tenantId: string;
  occurredAt: number;
}): EvaluationLifecycleCompletedEventData {
  return {
    tenantId,
    projectId: tenantId,
    occurredAt,
    evaluationId: data.evaluationId,
    evaluatorType: data.evaluatorType,
    score: data.score,
    passed: data.passed,
  };
}
