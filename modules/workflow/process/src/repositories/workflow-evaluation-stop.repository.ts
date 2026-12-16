/** One evaluation run's stop, keyed by its project so a run id never reaches another project. */
export type WorkflowEvaluationRunRef = Readonly<{ projectId: string; runId: string }>;

/**
 * A Studio evaluation's stop signal, where every replica sees it: the replica streaming the run
 * reads it, whichever replica the Stop reached.
 */
export abstract class WorkflowEvaluationStopRepository {
  /** Records that the run should stop. */
  abstract requestStop(run: WorkflowEvaluationRunRef): Promise<void>;
  /** Whether a stop was recorded for the run. False where none was. */
  abstract isStopped(run: WorkflowEvaluationRunRef): Promise<boolean>;
}
