import { createTenantId } from "@langwatch/eventing";
import type { SuiteRunHeldBackRun, SuiteRunStateData } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import { MemorySuiteRunProcessingRepository } from "../../repositories/memory/memory.suite.repositories.ts";
import { SuiteModule } from "../suite.app.ts";

const STOPPED: SuiteRunHeldBackRun = {
  batchRunId: "batch_1",
  scenarioRunId: "run_2",
  scenarioId: "scenario_2",
  targetType: "http",
  targetReferenceId: "agent_1",
  closedStatus: "CANCELLED",
};

const state: SuiteRunStateData = {
  SuiteRunId: "suite_run_1",
  BatchRunId: "batch_1",
  ScenarioSetId: "set_1",
  SuiteId: "suite_1",
  Status: "IN_PROGRESS",
  Total: 2,
  StartedCount: 1,
  CompletedCount: 0,
  FailedCount: 0,
  Progress: 0,
  PassRateBps: null,
  CreatedAt: 1,
  UpdatedAt: 2,
  LastEventOccurredAt: 2,
  StartedAt: 1,
  FinishedAt: null,
  PassedCount: 0,
  GradedCount: 0,
  HeldBackRuns: [STOPPED],
};

/** The suite run's fold, stored in the real fold store, and the reader over it. */
async function storedFold() {
  const store = MemorySuiteRunProcessingRepository.create().openRunStateFoldStore();
  await store.store(state, { aggregateId: "batch_1", tenantId: createTenantId("project_1") });
  return SuiteModule.heldBackReader(store);
}

describe("SuiteModule.heldBackReader", () => {
  describe("given a stopped suite run's fold with a run closed before it was queued", () => {
    /** @scenario "A run delivered just as its suite run is stopped is refused, not started" */
    it("reads the run back with the status it closed with", async () => {
      const reader = await storedFold();

      await expect(
        reader.findHeldBackRuns({ tenantId: "project_1", batchRunId: "batch_1" }),
      ).resolves.toEqual([STOPPED]);
    });

    it("reads nothing for the same batch under another tenant", async () => {
      const reader = await storedFold();

      await expect(
        reader.findHeldBackRuns({ tenantId: "project_2", batchRunId: "batch_1" }),
      ).resolves.toEqual([]);
    });

    it("reads nothing for a batch the fold has not stored", async () => {
      const reader = await storedFold();

      await expect(
        reader.findHeldBackRuns({ tenantId: "project_1", batchRunId: "batch_2" }),
      ).resolves.toEqual([]);
    });
  });
});
