import type { WorkflowEvaluationRunRef } from "../repositories/workflow-evaluation-stop.repository.ts";

const STOP_KEY_PREFIX = "workflow_evaluation_stop:";

/** The Redis key of a run's stop: its project first, so a run id never reaches another project. */
export function evaluationStopKey(run: WorkflowEvaluationRunRef): string {
  return `${STOP_KEY_PREFIX}${run.projectId}:${run.runId}`;
}
