import {
  WorkflowEvaluationStopRepository,
  type WorkflowEvaluationRunRef,
} from "../workflow-evaluation-stop.repository.ts";

/** One process's stop flags, for a process with no shared Redis. */
export class MemoryWorkflowEvaluationStopRepository extends WorkflowEvaluationStopRepository {
  static create(): MemoryWorkflowEvaluationStopRepository {
    return new MemoryWorkflowEvaluationStopRepository();
  }

  private readonly stopped = new Set<string>();

  private constructor() {
    super();
  }

  requestStop(run: WorkflowEvaluationRunRef): Promise<void> {
    this.stopped.add(JSON.stringify([run.projectId, run.runId]));

    return Promise.resolve();
  }

  isStopped(run: WorkflowEvaluationRunRef): Promise<boolean> {
    return Promise.resolve(this.stopped.has(JSON.stringify([run.projectId, run.runId])));
  }
}
