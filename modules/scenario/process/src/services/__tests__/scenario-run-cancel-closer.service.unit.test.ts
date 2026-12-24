import { describe, expect, it, vi } from "vitest";

import type { ExecutionJobData } from "../scenario-execution-pool.service.ts";
import {
  BATCH_STOPPED_RUN_ERROR,
  ScenarioRunCancelCloserService,
} from "../scenario-run-cancel-closer.service.ts";

const job: ExecutionJobData = {
  projectId: "project-1",
  scenarioId: "scenario-1",
  scenarioRunId: "run-1",
  batchRunId: "batch-1",
  setId: "set-1",
  target: { type: "http", referenceId: "agent-1" },
};

function closer(stoppedBatches: string[] = []) {
  const finishUnsuccessfulRun = vi.fn().mockResolvedValue(undefined);
  const service = ScenarioRunCancelCloserService.create({
    batchStops: {
      isStopped: async ({ projectId, batchRunId }) =>
        projectId === "project-1" && stoppedBatches.includes(batchRunId),
    },
    runs: { finishUnsuccessfulRun },
  });
  return { service, finishUnsuccessfulRun };
}

describe("ScenarioRunCancelCloserService", () => {
  describe("given a run whose batch a stop reached", () => {
    /** @scenario "A run of a stopped batch that no cancel reached is never started" */
    it("answers that its batch was stopped", async () => {
      await expect(closer(["batch-1"]).service.wasBatchStopped(job)).resolves.toBe(true);
    });
  });

  describe("given a run of another batch", () => {
    it("answers that its batch was not stopped", async () => {
      await expect(closer(["batch-2"]).service.wasBatchStopped(job)).resolves.toBe(false);
    });
  });

  describe("when a run is closed as cancelled", () => {
    it("finishes it cancelled with the reason given", async () => {
      const { service, finishUnsuccessfulRun } = closer();

      await service.close(job, BATCH_STOPPED_RUN_ERROR);

      expect(finishUnsuccessfulRun).toHaveBeenCalledWith({
        projectId: "project-1",
        scenarioId: "scenario-1",
        setId: "set-1",
        batchRunId: "batch-1",
        scenarioRunId: "run-1",
        error: BATCH_STOPPED_RUN_ERROR,
        cancelled: true,
      });
    });

    it("names the user as the reason when none is given", async () => {
      const { service, finishUnsuccessfulRun } = closer();

      await service.close(job, undefined);

      expect(finishUnsuccessfulRun).toHaveBeenCalledWith(
        expect.objectContaining({ error: "Cancelled by user", cancelled: true }),
      );
    });
  });
});
