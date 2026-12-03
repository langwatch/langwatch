/**
 * Analytics' reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * evaluation rows and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE,
  ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/analytics-contract";
import { MemoryEventing } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  MemoryAnalyticsEvaluationRepository,
  type MemoryEvaluationAnalyticsTable,
} from "../../repositories/memory/memory.analytics-persistence.repository.ts";
import { AnalyticsTraceErasureService } from "../analytics-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const SEEDED = [
  { projectId: "project-1", traceId: "trace-erased" },
  { projectId: "project-1", traceId: "trace-kept" },
  { projectId: "project-2", traceId: "trace-erased" },
] as const;
const ALL = ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"];
const LEFT_AFTER_ERASURE = ["project-1/trace-kept", "project-2/trace-erased"];

/** The evaluation rows while they refuse deletes, as an unreachable ClickHouse does. */
class RefusingEvaluations extends MemoryAnalyticsEvaluationRepository {
  refuses = true;

  static override create({
    table,
  }: Readonly<{ table: MemoryEvaluationAnalyticsTable }>): RefusingEvaluations {
    return new RefusingEvaluations(table);
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

async function seeded({
  evaluations = MemoryAnalyticsEvaluationRepository.create({ table: new Map() }),
}: { evaluations?: MemoryAnalyticsEvaluationRepository } = {}) {
  const occurredAtMs = Date.UTC(2026, 9, 1);
  for (const { projectId, traceId } of SEEDED) {
    await evaluations.upsert({
      row: {
        tenantId: projectId,
        evaluationId: `evaluation-of-${traceId}`,
        version: "2026-10-01",
        occurredAtMs,
        createdAtMs: occurredAtMs,
        updatedAtMs: occurredAtMs,
        evaluatorType: "custom/judge",
        evaluatorName: "Judge",
        status: "processed",
        isGuardrail: false,
        passed: true,
        score: 1,
        label: null,
        model: null,
        traceId,
        userId: "end-user-1",
        conversationId: null,
        customerId: null,
        origin: null,
        durationMs: 10,
        totalCost: null,
        nonBilledCost: null,
        attributes: {},
        startedAtMs: occurredAtMs,
        completedAtMs: occurredAtMs,
      },
      retentionDays: 30,
    });
  }

  const eventing = MemoryEventing.create();
  const service = AnalyticsTraceErasureService.create({ evaluations });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = async () => {
    const found = await Promise.all(
      SEEDED.map(({ projectId, traceId }) =>
        evaluations.findLatest({
          tenantId: projectId,
          evaluationId: `evaluation-of-${traceId}`,
        }),
      ),
    );
    return found.flat().map(({ row }) => `${row.tenantId}/${row.traceId}`);
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: ANALYTICS_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, left, facts };
}

const erasedFact = {
  type: ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("AnalyticsTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no evaluation_analytics row of them, keeps every other, and records the chunk", async () => {
      const { service, left, facts } = await seeded();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["trace"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const evaluations = RefusingEvaluations.create({ table: new Map() });
      const { service, left, facts } = await seeded({ evaluations });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);

      evaluations.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await seeded({
        evaluations: RefusingEvaluations.create({ table: new Map() }),
      });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });
});
