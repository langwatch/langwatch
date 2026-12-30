/**
 * Stopping a suite run reaches the suite run itself, not only the runs the scenario owner holds.
 * Spec: modules/suite/specs/suite-run-max-parallel.feature
 */
import type { CancelScenarioBatchInput } from "@langwatch/scenario-contract";
import type { CancelSuiteRunCommandData } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import { SuiteRunCancellationService } from "../suite-run-cancellation.service.ts";

const input: CancelScenarioBatchInput = {
  projectId: "project_1",
  scenarioSetId: "__internal__suite_1__suite",
  batchRunId: "batch_1",
};

/** What each side was told, in the order it was told. */
function recordingDeps() {
  const told: string[] = [];
  const suiteRunCancels: CancelSuiteRunCommandData[] = [];
  const batchCancels: CancelScenarioBatchInput[] = [];
  return {
    told,
    suiteRunCancels,
    batchCancels,
    deps: {
      runItems: {
        cancelSuiteRun: async (data: CancelSuiteRunCommandData) => {
          told.push("suite run");
          suiteRunCancels.push(data);
        },
      },
      scenarios: {
        cancelBatchRun: async (batch: CancelScenarioBatchInput) => {
          told.push("scenario runs");
          batchCancels.push(batch);
          return { cancelledCount: 0, skippedCount: 1 };
        },
      },
    },
  };
}

describe("SuiteRunCancellationService", () => {
  describe("when a suite run is stopped with no run in flight to cancel", () => {
    /** @scenario "Stopping the suite run between runs queues nothing further" */
    it("tells the suite run itself to stop, then cancels the runs in flight", async () => {
      const recording = recordingDeps();
      const service = SuiteRunCancellationService.create(recording.deps);

      const result = await service.cancel(input);

      expect(recording.told).toEqual(["suite run", "scenario runs"]);
      expect(recording.suiteRunCancels).toEqual([
        { tenantId: "project_1", batchRunId: "batch_1", occurredAt: expect.any(Number) },
      ]);
      expect(recording.batchCancels).toEqual([input]);
      expect(result).toEqual({ cancelledCount: 0, skippedCount: 1 });
    });
  });

  describe("when the suite run cannot be told", () => {
    it("fails without cancelling, so the person can stop it again", async () => {
      const recording = recordingDeps();
      const service = SuiteRunCancellationService.create({
        ...recording.deps,
        runItems: {
          cancelSuiteRun: async () => {
            throw new Error("queue unavailable");
          },
        },
      });

      await expect(service.cancel(input)).rejects.toThrow("queue unavailable");
      expect(recording.batchCancels).toEqual([]);
    });
  });
});
