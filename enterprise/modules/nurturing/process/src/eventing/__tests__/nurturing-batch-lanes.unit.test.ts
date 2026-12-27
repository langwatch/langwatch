// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/nurturing.feature
 */
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
} from "@langwatch/evaluation-contract";
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import { SIMULATION_RUN_EVENT_TYPES } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TRACE_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { NURTURING_BATCH_MAX } from "../nurturing-batch.subscriber.ts";
import { nurturingEvaluationReportedDaysMap } from "../nurturing-project-usage.pipeline.ts";
import { buildNurturingPipeline } from "../nurturing.pipeline.ts";

const MORNING = 1_791_280_800_000;
const NEXT_DAY = 1_791_334_800_000;

/** Nurturing's pipeline with every delivered signal recorded, its peer lanes by event type. */
function nurturingRecordingDeliveries() {
  const delivered: NurturingSignal[] = [];
  const counted: unknown[][] = [];
  const pipeline = buildNurturingPipeline({
    organizationMembers: async () => ["user-1"],
    organizationAdmins: async () => ["user-1"],
    projectOrganization: async () => null,
    deliver: async ({ signal }) => void delivered.push(signal),
    guidedTurnFailed: async () => undefined,
    usageReportReceived: async () => undefined,
    evaluationsCompleted: async ({ evaluations }) => void counted.push([...evaluations]),
    simulationRunsFinished: async () => undefined,
    codingSessionsStored: async () => undefined,
    forgetErasedUser: async () => undefined,
    virtualKeyCreated: async () => undefined,
    keyBudgetCrossed: async () => undefined,
    keyFirstRequested: async () => undefined,
    unbudgetedSpendRecorded: async () => undefined,
    governanceSourceConnected: async () => undefined,
    governanceSourceLive: async () => undefined,
  });
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({ registerEventSubscriber: (subscriber) => void subscribers.push(subscriber) });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const laneOf = (type: string) =>
    subscribers.filter(({ eventTypes }) => eventTypes.includes(type));
  /** Hands the events to the type's batched lane as one coalesced batch, as the queue would. */
  const deliverBatch = async (type: string, events: Event[]) => {
    for (const lane of laneOf(type).filter(({ handleBatch }) => handleBatch)) {
      await lane.handleBatch?.(
        events,
        events.map((event) => ({ tenantId: event.tenantId, aggregateId: event.aggregateId })),
      );
    }
  };
  return { delivered, counted, laneOf, deliverBatch };
}

function traceReceived(occurredAt: number): Event {
  return {
    id: `evt-trace-${occurredAt}`,
    aggregateId: `project-1:${occurredAt}`,
    aggregateType: "trace_project",
    tenantId: createTenantId("project-1"),
    createdAt: occurredAt,
    occurredAt,
    type: TRACE_RECEIVED_EVENT_TYPE,
    version: "2026-10-01",
    data: {
      tenantId: "project-1",
      projectId: "project-1",
      userId: "admin-1",
      occurredAt,
      organizationCreatedAt: occurredAt,
      onboardingVariant: "guided",
    },
    idempotencyKey: `project-1:trace_received:${occurredAt}`,
  } as Event;
}

function evaluationSettled(evaluationId: string): Event {
  return {
    id: `evt-${evaluationId}`,
    aggregateId: evaluationId,
    aggregateType: "evaluation_lifecycle",
    tenantId: createTenantId("project-1"),
    createdAt: MORNING,
    occurredAt: MORNING,
    type: EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE,
    version: "2026-10-01",
    data: { tenantId: "project-1", occurredAt: MORNING, projectId: "project-1", evaluationId },
    idempotencyKey: `project-1:${evaluationId}:lifecycle_completed`,
  } as Event;
}

function evaluationReported(evaluationId: string): Event {
  return {
    id: `evt-reported-${evaluationId}`,
    aggregateId: evaluationId,
    aggregateType: "evaluation",
    tenantId: createTenantId("project-1"),
    createdAt: MORNING,
    occurredAt: MORNING,
    type: EVALUATION_REPORTED_EVENT_TYPE,
    version: "2026-10-01",
    data: {
      evaluationId,
      evaluatorId: "evaluator-1",
      evaluatorType: "langevals/exact_match",
      status: "processed",
      passed: true,
    },
    idempotencyKey: `project-1:${evaluationId}:reported`,
  } as Event;
}

describe("nurturing's batched lanes", () => {
  describe("when nurturing's pipeline is built", () => {
    it("queues the busy lanes per project and drains a backed-up project's facts together", () => {
      const { laneOf } = nurturingRecordingDeliveries();
      const busy = [
        ...laneOf(EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE),
        ...laneOf(EVALUATION_REPORTED_EVENT_TYPE).filter(({ handleBatch }) => handleBatch),
        ...laneOf(TRACE_RECEIVED_EVENT_TYPE),
        ...laneOf(SIMULATION_RUN_EVENT_TYPES.FINISHED).filter(({ handleBatch }) => handleBatch),
      ];

      expect(busy).toHaveLength(4);
      for (const lane of busy) {
        expect(lane.options?.coalesceMaxBatch).toBe(NURTURING_BATCH_MAX);
        expect(lane.handleBatch).toBeTypeOf("function");
        expect(lane.options?.groupKeyFn?.(evaluationSettled("eval-1"))).toBe(
          lane.options?.groupKeyFn?.(evaluationSettled("eval-2")),
        );
      }
    });
  });

  describe("when a backed-up project's settled evaluations arrive as one batch", () => {
    /** @scenario "A backed-up project's settled evaluations are counted in one step and send one update" */
    it("hands them to the count in one call", async () => {
      const { counted, deliverBatch } = nurturingRecordingDeliveries();

      await deliverBatch(EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE, [
        evaluationSettled("eval-1"),
        evaluationSettled("eval-2"),
        evaluationSettled("eval-3"),
      ]);

      expect(counted).toHaveLength(1);
      expect(counted[0]).toMatchObject([
        { evaluationId: "eval-1" },
        { evaluationId: "eval-2" },
        { evaluationId: "eval-3" },
      ]);
    });
  });

  describe("when evaluation reports a backed-up project's evaluations", () => {
    /** @scenario "A reported evaluation is counted as a settled evaluation of its project" */
    it("counts them in one call under the tenant, as the settled lane would", async () => {
      const { counted, deliverBatch } = nurturingRecordingDeliveries();

      await deliverBatch(EVALUATION_REPORTED_EVENT_TYPE, [
        evaluationReported("eval-1"),
        evaluationReported("eval-2"),
      ]);
      await deliverBatch(EVALUATION_LIFECYCLE_COMPLETED_EVENT_TYPE, [evaluationSettled("eval-1")]);

      expect(counted).toHaveLength(2);
      expect(counted[0]).toMatchObject([
        {
          projectId: "project-1",
          evaluationId: "eval-1",
          occurredAt: MORNING,
          evaluatorType: "langevals/exact_match",
          passed: true,
        },
        { projectId: "project-1", evaluationId: "eval-2" },
      ]);
      expect(counted[1]).toMatchObject([{ projectId: "project-1", evaluationId: "eval-1" }]);
    });
  });

  describe("when the queue asks which lanes are limited", () => {
    /** @scenario "The jobs an evaluation's result starts in another pipeline are limited" */
    it("limits the lane for a reported evaluation, going first, and not the traces' lanes", () => {
      const { laneOf } = nurturingRecordingDeliveries();
      const limitsOf = (type: string) => laneOf(type).map(({ options }) => options?.limitedSlots);

      expect(limitsOf(EVALUATION_REPORTED_EVENT_TYPE)).toEqual(["first"]);
      expect(new Set(limitsOf(TRACE_RECEIVED_EVENT_TYPE))).toEqual(new Set([undefined]));

      const { map } = nurturingEvaluationReportedDaysMap({ recordDays: async () => undefined });
      expect(map.options?.limitedSlots).toBe("first");
    });
  });

  describe("when evaluation reports backfill results", () => {
    /** @scenario "Backfill results are not billed and do not count as product use" */
    it("counts only the results that are not backfill", async () => {
      const { counted, deliverBatch } = nurturingRecordingDeliveries();
      const backfill = evaluationReported("eval-1");

      await deliverBatch(EVALUATION_REPORTED_EVENT_TYPE, [
        { ...backfill, data: { ...(backfill.data as object), origin: "backfill" } } as Event,
        evaluationReported("eval-2"),
      ]);

      expect(counted).toHaveLength(1);
      expect(counted[0]).toEqual([expect.objectContaining({ evaluationId: "eval-2" })]);
    });
  });

  describe("when evaluation reports an audit result", () => {
    /** @scenario "An audit result is no use of the product" */
    it("counts only the ordinary result", async () => {
      const { counted, deliverBatch } = nurturingRecordingDeliveries();
      const audit = evaluationReported("eval-1");

      await deliverBatch(EVALUATION_REPORTED_EVENT_TYPE, [
        { ...audit, data: { ...(audit.data as object), origin: "audit" } } as Event,
        evaluationReported("eval-2"),
      ]);

      expect(counted).toEqual([[expect.objectContaining({ evaluationId: "eval-2" })]]);
    });
  });

  describe("when evaluation records a failed attempt", () => {
    /** @scenario "A failed evaluation attempt is not counted" */
    it("has no lane for it", () => {
      const { laneOf } = nurturingRecordingDeliveries();

      expect(laneOf(EVALUATION_ATTEMPT_FAILED_EVENT_TYPE)).toEqual([]);
    });
  });

  describe("when a backed-up project's traces arrive as one batch", () => {
    /** @scenario "A backed-up project's traces tell Customer.io once" */
    it("sends trace_received once for the latest trace and one active day per day", async () => {
      const { delivered, deliverBatch } = nurturingRecordingDeliveries();

      await deliverBatch(TRACE_RECEIVED_EVENT_TYPE, [
        traceReceived(MORNING),
        traceReceived(NEXT_DAY),
        traceReceived(MORNING + 1_000),
      ]);

      expect(delivered.filter(({ kind }) => kind === "trace_received")).toMatchObject([
        { occurredAt: NEXT_DAY, sourceEventId: `project-1:${NEXT_DAY}` },
      ]);
      expect(delivered.filter(({ kind }) => kind === "project_active_day")).toHaveLength(2);
    });
  });
});
