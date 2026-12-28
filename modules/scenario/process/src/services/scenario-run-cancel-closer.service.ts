import type { ScenarioExecutionService } from "@langwatch/scenario-contract";

import type { ScenarioBatchStopReader } from "../repositories/scenario-batch-stop.repository.ts";
import type { ExecutionJobData } from "./scenario-execution-pool.service.ts";

/** What a run of a stopped batch closes with when the worker picks it up and never starts it. */
export const BATCH_STOPPED_RUN_ERROR =
  "The suite run was stopped before this run started. Run the suite again to start it.";

/**
 * Closes a worker's run as cancelled, and answers whether a stop reached its batch. The stop mark
 * is read, never written: a stop that read the batch before this run showed broadcast no cancel
 * for it, so the mark is all that reaches it.
 */
export class ScenarioRunCancelCloserService {
  static create(deps: {
    batchStops: ScenarioBatchStopReader;
    runs: Pick<ScenarioExecutionService, "finishUnsuccessfulRun">;
  }): ScenarioRunCancelCloserService {
    return new ScenarioRunCancelCloserService(deps);
  }

  private constructor(
    private readonly deps: {
      batchStops: ScenarioBatchStopReader;
      runs: Pick<ScenarioExecutionService, "finishUnsuccessfulRun">;
    },
  ) {}

  wasBatchStopped(jobData: ExecutionJobData): Promise<boolean> {
    return this.deps.batchStops.isStopped({
      projectId: jobData.projectId,
      batchRunId: jobData.batchRunId,
    });
  }

  /** Finishes the run as cancelled, with `error` as its reason ("Cancelled by user" when none). */
  async close(jobData: ExecutionJobData, error: string | undefined): Promise<void> {
    await this.deps.runs.finishUnsuccessfulRun({
      projectId: jobData.projectId,
      scenarioId: jobData.scenarioId,
      setId: jobData.setId,
      batchRunId: jobData.batchRunId,
      scenarioRunId: jobData.scenarioRunId,
      error: error ?? "Cancelled by user",
      cancelled: true,
    });
  }
}
