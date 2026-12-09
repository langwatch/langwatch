/**
 * What a one-at-a-time suite run does with each run its manager sends: queue it, or close it so
 * the next one goes. Spec: modules/suite/specs/suite-run-one-at-a-time.feature
 */
import { LimitExceededError } from "@langwatch/enterprise-licensing-contract";
import type { QueueSimulationRunInput, ScenarioApi } from "@langwatch/scenario-contract";
import type { CompleteSuiteRunItemCommandData, SuiteRunQueuedRun } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SUITE_RUN_QUEUE_ATTEMPTS } from "../../eventing/suite-run-one-at-a-time.process.ts";
import { SuiteRunOneAtATimeService } from "../suite-run-one-at-a-time.service.ts";

const RUN: SuiteRunQueuedRun = {
  projectId: "project_1",
  scenarioId: "scenario_1",
  scenarioRunId: "run_a",
  batchRunId: "batch_1",
  setId: "__internal__suite_1__suite",
  name: "Refund flow",
  target: { type: "http", referenceId: "agent_1" },
  parameters: { tier: "gold" },
  secretParameters: {},
  scenarioVersion: 3,
};

function harness(queue: (input: QueueSimulationRunInput) => Promise<void> = async () => {}) {
  const queued: QueueSimulationRunInput[] = [];
  const closed: CompleteSuiteRunItemCommandData[] = [];
  const service = SuiteRunOneAtATimeService.create({
    scenarios: createApiFixture<ScenarioApi>({
      queueSimulationRun: async (input) => {
        await queue(input);
        queued.push(input);
      },
    }),
    runItems: {
      completeSuiteRunItem: async (data) => {
        closed.push(data);
      },
    },
  });
  return { service, queued, closed };
}

describe("SuiteRunOneAtATimeService", () => {
  describe("when the manager sends a run", () => {
    /** @scenario "Each next run is queued once the one before it finished" */
    it("hands the scenario owner the run whole, as the start carried it", async () => {
      const { service, queued, closed } = harness();

      await service.queueRun(RUN, { attempt: 1 });

      expect(queued).toEqual([
        expect.objectContaining({
          scenarioRunId: "run_a",
          batchRunId: "batch_1",
          name: "Refund flow",
          parameters: { tier: "gold" },
          scenarioVersion: 3,
        }),
      ]);
      expect(closed).toEqual([]);
    });
  });

  describe("when the run cap refuses the run", () => {
    /** @scenario "A run that cannot be queued closes as an error and the next one goes" */
    it("closes it as an error at once, so the next run goes", async () => {
      const { service, closed } = harness(async () => {
        throw new LimitExceededError("scenarioRuns", 100, 100);
      });

      await service.queueRun(RUN, { attempt: 1 });

      expect(closed).toEqual([
        expect.objectContaining({
          tenantId: "project_1",
          batchRunId: "batch_1",
          scenarioRunId: "run_a",
          status: "ERROR",
          error: "The plan's monthly scenario run cap refused this run.",
          notQueued: true,
        }),
      ]);
    });
  });

  describe("when queueing the run fails", () => {
    /** @scenario "A run that cannot be queued closes as an error and the next one goes" */
    it("throws on an earlier attempt, so the outbox tries again", async () => {
      const { service, closed } = harness(async () => {
        throw new Error("queue unavailable");
      });

      await expect(service.queueRun(RUN, { attempt: 1 })).rejects.toThrow("queue unavailable");
      expect(closed).toEqual([]);
    });

    /** @scenario "A run that cannot be queued closes as an error and the next one goes" */
    it("closes it as an error at once when the refusal can never pass", async () => {
      const { service, closed } = harness(async () => {
        throw Object.assign(new Error("agent offline"), { retryable: false, fault: "customer" });
      });

      await service.queueRun(RUN, { attempt: 1 });

      expect(closed).toEqual([
        expect.objectContaining({ scenarioRunId: "run_a", status: "ERROR" }),
      ]);
    });

    /** @scenario "A run that cannot be queued closes as an error and the next one goes" */
    it("closes it as an error on the last attempt", async () => {
      const { service, closed } = harness(async () => {
        throw new Error("queue unavailable");
      });

      await service.queueRun(RUN, { attempt: SUITE_RUN_QUEUE_ATTEMPTS });

      expect(closed).toEqual([
        expect.objectContaining({ scenarioRunId: "run_a", status: "ERROR", notQueued: true }),
      ]);
    });
  });

  describe("when the manager closes a run it will not queue", () => {
    /** @scenario "Cancelling the suite run queues nothing further" */
    it("closes the item as cancelled without queueing it", async () => {
      const { service, queued, closed } = harness();

      await service.closeRun({
        tenantId: "project_1",
        batchRunId: "batch_1",
        scenarioRunId: "run_b",
        scenarioId: "scenario_1",
      });

      expect(queued).toEqual([]);
      expect(closed).toEqual([
        expect.objectContaining({ scenarioRunId: "run_b", status: "CANCELLED" }),
      ]);
    });
  });
});
