import type { FoldProjectionStore } from "@langwatch/eventing";
import { createTenantId } from "@langwatch/eventing";
import { SUITE_RUN_EVENT_TYPES, SUITE_RUN_EVENT_VERSIONS } from "@langwatch/suite-contract";
import type {
  SuiteRunCancelRequestedEvent,
  SuiteRunItemCompletedEvent,
  SuiteRunItemStartedEvent,
  SuiteRunQueuedRun,
  SuiteRunStartedEvent,
} from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import {
  type SuiteRunStateData,
  SuiteRunStateFoldProjection,
} from "../suite-run-state.projection.ts";

const noopStore: FoldProjectionStore<SuiteRunStateData> = {
  store: async () => {},
  get: async () => ({ kind: "empty" as const }),
};
const projection = SuiteRunStateFoldProjection.create({ store: noopStore });

const TEST_TENANT_ID = createTenantId("tenant-1");

function createStartedEvent(
  overrides: Partial<SuiteRunStartedEvent["data"]> = {},
): SuiteRunStartedEvent {
  return {
    id: "event-1",
    aggregateId: "batch-1",
    aggregateType: "suite_run",
    tenantId: TEST_TENANT_ID,
    createdAt: 1000,
    occurredAt: 1000,
    type: SUITE_RUN_EVENT_TYPES.STARTED,
    version: SUITE_RUN_EVENT_VERSIONS.STARTED,
    data: {
      batchRunId: "batch-1",
      scenarioSetId: "set-1",
      suiteId: "suite-1",
      total: 5,
      scenarioIds: ["s1", "s2", "s3", "s4", "s5"],
      targetIds: ["t1"],
      ...overrides,
    },
  };
}

function createItemStartedEvent(
  overrides: Partial<SuiteRunItemStartedEvent["data"]> = {},
): SuiteRunItemStartedEvent {
  return {
    id: "event-2",
    aggregateId: "batch-1",
    aggregateType: "suite_run",
    tenantId: TEST_TENANT_ID,
    createdAt: 2000,
    occurredAt: 2000,
    type: SUITE_RUN_EVENT_TYPES.ITEM_STARTED,
    version: SUITE_RUN_EVENT_VERSIONS.ITEM_STARTED,
    data: {
      batchRunId: "batch-1",
      scenarioRunId: "run-1",
      scenarioId: "s1",
      ...overrides,
    },
  };
}

function createItemCompletedEvent(
  overrides: Partial<SuiteRunItemCompletedEvent["data"]> = {},
): SuiteRunItemCompletedEvent {
  return {
    id: "event-4",
    aggregateId: "batch-1",
    aggregateType: "suite_run",
    tenantId: TEST_TENANT_ID,
    createdAt: 4000,
    occurredAt: 4000,
    type: SUITE_RUN_EVENT_TYPES.ITEM_COMPLETED,
    version: SUITE_RUN_EVENT_VERSIONS.ITEM_COMPLETED,
    data: {
      batchRunId: "batch-1",
      scenarioRunId: "run-1",
      scenarioId: "s1",
      status: "SUCCESS",
      verdict: "success",
      durationMs: 1500,
      ...overrides,
    },
  };
}

function createCancelRequestedEvent(): SuiteRunCancelRequestedEvent {
  return {
    id: "event-5",
    aggregateId: "batch-1",
    aggregateType: "suite_run",
    tenantId: TEST_TENANT_ID,
    createdAt: 5000,
    occurredAt: 5000,
    type: SUITE_RUN_EVENT_TYPES.CANCEL_REQUESTED,
    version: SUITE_RUN_EVENT_VERSIONS.CANCEL_REQUESTED,
    data: { batchRunId: "batch-1" },
  };
}

describe("suiteRunState fold projection", () => {
  describe("when applying STARTED event", () => {
    it("sets IDs, total, and status to IN_PROGRESS", () => {
      const state = projection.init();
      const result = projection.apply(state, createStartedEvent());

      expect(result.BatchRunId).toBe("batch-1");
      expect(result.ScenarioSetId).toBe("set-1");
      expect(result.SuiteId).toBe("suite-1");
      expect(result.Total).toBe(5);
      expect(result.Status).toBe("IN_PROGRESS");
      expect(result.StartedAt).toBe(1000);
    });
  });

  describe("when applying ITEM_STARTED event", () => {
    it("increments StartedCount", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent());
      state = projection.apply(state, createItemStartedEvent());

      expect(state.StartedCount).toBe(1);
    });
  });

  describe("when applying ITEM_COMPLETED event", () => {
    it("increments CompletedCount for SUCCESS status", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 3 }));
      state = projection.apply(state, createItemCompletedEvent({ status: "SUCCESS" }));

      expect(state.CompletedCount).toBe(1);
      expect(state.FailedCount).toBe(0);
      expect(state.Progress).toBe(1);
    });

    it("increments FailedCount for FAILURE status", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 3 }));
      state = projection.apply(state, createItemCompletedEvent({ status: "FAILURE" }));

      expect(state.CompletedCount).toBe(0);
      expect(state.FailedCount).toBe(1);
      expect(state.Progress).toBe(1);
    });

    it("increments FailedCount for ERROR status", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 3 }));
      state = projection.apply(state, createItemCompletedEvent({ status: "ERROR" }));

      expect(state.FailedCount).toBe(1);
    });

    it("computes PassRateBps from verdict", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 3 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-1",
          status: "SUCCESS",
          verdict: "success",
        }),
      );
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-2",
          status: "SUCCESS",
          verdict: "failure",
        }),
      );

      expect(state.PassedCount).toBe(1);
      expect(state.GradedCount).toBe(2);
      expect(state.PassRateBps).toBe(5000); // 50%
    });

    it("sets PassRateBps to null when no verdicts", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 1 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({
          status: "SUCCESS",
          verdict: undefined,
        }),
      );

      expect(state.PassRateBps).toBeNull();
    });

    it("derives final status SUCCESS when all items pass", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 2 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-1",
          status: "SUCCESS",
        }),
      );
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-2",
          status: "SUCCESS",
        }),
      );

      expect(state.Status).toBe("SUCCESS");
      expect(state.FinishedAt).toBe(4000);
    });

    it("derives final status FAILURE when any item fails", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 2 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-1",
          status: "SUCCESS",
        }),
      );
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-2",
          status: "FAILURE",
        }),
      );

      expect(state.Status).toBe("FAILURE");
      expect(state.FinishedAt).toBe(4000);
    });

    it("stays IN_PROGRESS when not all items are done", () => {
      let state = projection.init();
      state = projection.apply(state, createStartedEvent({ total: 3 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({
          status: "SUCCESS",
        }),
      );

      expect(state.Status).toBe("IN_PROGRESS");
      expect(state.FinishedAt).toBeNull();
    });
  });

  describe("when a run's setup failed", () => {
    /**
     * A run whose setup failed or timed out finishes ERROR with no verdict (ADR-180).
     * @scenario "Setup failures are excluded from the suite roll-up"
     */
    it("leaves that run out of the pass-rate denominator", () => {
      let state = projection.apply(projection.init(), createStartedEvent({ total: 3 }));
      state = projection.apply(
        state,
        createItemCompletedEvent({ scenarioRunId: "run-1", status: "SUCCESS", verdict: "success" }),
      );
      state = projection.apply(
        state,
        createItemCompletedEvent({ scenarioRunId: "run-2", status: "FAILURE", verdict: "failure" }),
      );
      const notScored = createItemCompletedEvent({ scenarioRunId: "run-3", status: "ERROR" });
      delete notScored.data.verdict;
      state = projection.apply(state, notScored);

      expect(state.GradedCount).toBe(2);
      expect(state.PassedCount).toBe(1);
      expect(state.PassRateBps).toBe(5000);
    });
  });

  describe("given a suite run capped at 1 over 4 runs", () => {
    const planRun = (scenarioRunId: string): SuiteRunQueuedRun => ({
      projectId: "tenant-1",
      scenarioId: `scenario-${scenarioRunId}`,
      scenarioRunId,
      batchRunId: "batch-1",
      setId: "set-1",
      name: `Scenario ${scenarioRunId}`,
      target: { type: "http", referenceId: "agent-1" },
      parameters: {},
      secretParameters: {},
    });
    const startedCapped = () =>
      createStartedEvent({
        total: 4,
        maxParallelPlan: {
          maxParallel: 1,
          runs: ["run-1", "run-2", "run-3", "run-4"].map(planRun),
        },
      });

    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("lists every run as held back when it starts", () => {
      const state = projection.apply(projection.init(), startedCapped());

      expect(state.HeldBackRuns).toEqual([
        {
          batchRunId: "batch-1",
          scenarioRunId: "run-1",
          scenarioId: "scenario-run-1",
          name: "Scenario run-1",
          targetType: "http",
          targetReferenceId: "agent-1",
        },
        expect.objectContaining({ scenarioRunId: "run-2" }),
        expect.objectContaining({ scenarioRunId: "run-3" }),
        expect.objectContaining({ scenarioRunId: "run-4" }),
      ]);
    });

    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("drops a run once it starts", () => {
      let state = projection.apply(projection.init(), startedCapped());
      state = projection.apply(state, createItemStartedEvent({ scenarioRunId: "run-1" }));

      expect(state.HeldBackRuns?.map((run) => run.scenarioRunId)).toEqual([
        "run-2",
        "run-3",
        "run-4",
      ]);
    });

    /** @scenario "A stopped capped suite run keeps listing the runs it never queued" */
    it("keeps a run closed before queueing, with the status it closed with", () => {
      let state = projection.apply(projection.init(), startedCapped());
      state = projection.apply(
        state,
        createItemCompletedEvent({
          scenarioRunId: "run-3",
          status: "CANCELLED",
          verdict: undefined,
          notQueued: true,
        }),
      );

      expect(state.HeldBackRuns?.find((run) => run.scenarioRunId === "run-3")).toEqual(
        expect.objectContaining({ closedStatus: "CANCELLED" }),
      );
      expect(state.HeldBackRuns?.filter((run) => !run.closedStatus)).toHaveLength(3);
    });

    /** @scenario "A stopped capped suite run keeps listing the runs it never queued" */
    it("marks every run still waiting as cancelled once stopped, counting none yet", () => {
      let state = projection.apply(projection.init(), startedCapped());
      state = projection.apply(state, createItemStartedEvent({ scenarioRunId: "run-1" }));
      const before = state;
      state = projection.apply(state, createCancelRequestedEvent());

      expect(state.HeldBackRuns?.map((run) => [run.scenarioRunId, run.closedStatus])).toEqual([
        ["run-2", "CANCELLED"],
        ["run-3", "CANCELLED"],
        ["run-4", "CANCELLED"],
      ]);
      expect(state.CompletedCount).toBe(before.CompletedCount);
      expect(state.Status).toBe("IN_PROGRESS");
    });
  });

  describe("given a suite run with no max", () => {
    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("holds no run back", () => {
      const state = projection.apply(projection.init(), createStartedEvent());

      expect(state.HeldBackRuns).toEqual([]);
    });
  });
});
