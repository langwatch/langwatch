/** One batch run, as a stop names it. */
export type StoppedBatch = { projectId: string; batchRunId: string };

/**
 * The batches a stop has reached, written before the stop cancels anything, so a run of a stopped
 * batch is refused at queueing whatever the run folds have caught up to.
 */
export interface ScenarioBatchStopRepository {
  markStopped(batch: StoppedBatch): Promise<void>;
  isStopped(batch: StoppedBatch): Promise<boolean>;
}

/** Read-only: whether a stop reached a batch, for a reader that must never mark one. */
export type ScenarioBatchStopReader = Pick<ScenarioBatchStopRepository, "isStopped">;
