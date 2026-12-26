/**
 * @vitest-environment node
 * An evaluation sent with a trace holds that trace's text, so none is stored once it is erased.
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { createTenantId, EventUtils } from "@langwatch/eventing";
import { MemoryEventing } from "@langwatch/eventing/testing";
import { COLLECTOR_EVALUATION_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryTraceErasureStorageRepository } from "../../../../repositories/memory/memory.trace-erasure-storage.repository.ts";
import { MemoryTraceRemovalRepository } from "../../../../repositories/memory/memory.trace-removal.repository.ts";
import { TraceErasedWriteService } from "../../../removal/services/trace-erased-write.service.ts";
import {
  type CollectorEvaluationReceivedEvent,
  TRACE_COLLECTOR_EVALUATION_AGGREGATE_TYPE,
  TRACE_COLLECTOR_EVALUATIONS_EVENT_VERSION,
} from "../trace-collector-evaluations.events.ts";
import { buildTraceCollectorEvaluationsPipeline } from "../trace-collector-evaluations.pipeline.ts";

const TENANT = "triage";

const received = (traceId: string) =>
  EventUtils.createEvent<CollectorEvaluationReceivedEvent>({
    aggregateType: TRACE_COLLECTOR_EVALUATION_AGGREGATE_TYPE,
    aggregateId: traceId,
    tenantId: createTenantId(TENANT),
    type: COLLECTOR_EVALUATION_RECEIVED_EVENT_TYPE,
    version: TRACE_COLLECTOR_EVALUATIONS_EVENT_VERSION,
    data: {
      tenantId: TENANT,
      traceId,
      evaluationId: `evaluation-${traceId}`,
      evaluatorId: "tone",
      evaluatorType: "custom",
      status: "processed",
      score: null,
      passed: true,
      label: null,
      details: null,
      error: null,
      occurredAt: 1_000,
    },
    occurredAt: 1_000,
    idempotencyKey: `evaluation-${traceId}`,
  });

describe("the collector evaluations pipeline", () => {
  describe("given an evaluation whose trace was deleted while it was queued", () => {
    /** @scenario An evaluation sent with a trace is not stored once the trace is deleted */
    it("stores no event of it, and the other trace's", async () => {
      const eventing = MemoryEventing.createStepped();
      const removals = MemoryTraceRemovalRepository.create();
      const pipeline = eventing.runtime.register(
        buildTraceCollectorEvaluationsPipeline({
          erasedWrites: TraceErasedWriteService.create({
            removals,
            storage: MemoryTraceErasureStorageRepository.create(),
          }),
        }),
      );
      await removals.insertRows({
        tenantId: TENANT,
        rows: [
          {
            tenantId: TENANT,
            traceId: "trace-gone",
            state: "deleted",
            occurredAt: 0,
            removedAt: 0,
            removedByUserId: "user-ana",
            eraseAt: null,
            requestId: "traceerasure_1",
            updatedAt: 0,
          },
        ],
      });

      await pipeline.service.storeEvents([received("trace-gone"), received("trace-kept")], {
        tenantId: createTenantId(TENANT),
      });

      const stored = async (aggregateId: string) =>
        (
          await eventing.eventsOf({
            tenantId: TENANT,
            aggregateType: TRACE_COLLECTOR_EVALUATION_AGGREGATE_TYPE,
            aggregateId,
          })
        ).length;
      expect(await stored("trace-gone")).toBe(0);
      expect(await stored("trace-kept")).toBe(1);
    });
  });
});
