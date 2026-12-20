/**
 * The evaluation rollup groups per project and minute, and writes a coalesced batch in one insert.
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluation-analytics-rollup.feature
 */
import type { AnalyticsEvaluationRollupAppendBatchInput } from "@langwatch/analytics-contract";
import {
  type EvaluationReportedEvent,
  evaluationReportedEventSchema,
} from "@langwatch/evaluation-contract";
import {
  createTenantId,
  type Event,
  MapProjectionExecutor,
  type MapProjectionDefinition,
  type ProjectionStoreContext,
} from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  EvaluationAnalyticsRollupMapProjection,
  type EvaluationAnalyticsRollupRow,
} from "../evaluation-analytics-rollup.projection.ts";
import {
  EvaluationAnalyticsRollupStore,
  type EvaluationRollupWrites,
} from "../evaluation-rollup.store.ts";

const TENANT = "project-1";
const MINUTE = Date.UTC(2026, 11, 18, 10, 17, 0);

function reported({
  id,
  evaluationId,
  occurredAt,
}: {
  id: string;
  evaluationId: string;
  occurredAt: number;
}): EvaluationReportedEvent {
  return evaluationReportedEventSchema.parse({
    type: "lw.evaluation.reported",
    id,
    tenantId: TENANT,
    aggregateId: evaluationId,
    aggregateType: "evaluation",
    createdAt: occurredAt,
    occurredAt,
    version: "2025-01-14",
    idempotencyKey: `${TENANT}:${evaluationId}:reported`,
    data: {
      evaluationId,
      evaluatorId: "monitor-1",
      evaluatorType: "langevals/exact_match",
      status: "processed",
      passed: true,
      score: 1,
    },
  });
}

function batchWriter() {
  const batches: AnalyticsEvaluationRollupAppendBatchInput[] = [];
  const analytics = createApiFixture<EvaluationRollupWrites>({
    appendEvaluationAnalyticsRollupBatch: async (input) => {
      batches.push(input);
    },
  });
  const store = EvaluationAnalyticsRollupStore.create({
    analytics,
    defaultRetentionDays: () => 49,
  });
  return { batches, store };
}

function contextOf(event: Event): ProjectionStoreContext {
  return {
    aggregateId: String(event.aggregateId),
    tenantId: createTenantId(String(event.tenantId)),
    retentionPolicy: { traces: 90 } as ProjectionStoreContext["retentionPolicy"],
  };
}

const groupKeyOf = (event: EvaluationReportedEvent): string => {
  const projection = EvaluationAnalyticsRollupMapProjection.create({ store: batchWriter().store });
  return projection.options.groupKeyFn(event);
};

describe("the evaluation rollup's queue groups", () => {
  describe("when two results of one project occurred in the same minute", () => {
    /** @scenario "Results of one project in the same minute share a queue group" */
    it("puts them in one group that coalesces", () => {
      const first = reported({ id: "e1", evaluationId: "eval-1", occurredAt: MINUTE + 1_000 });
      const second = reported({ id: "e2", evaluationId: "eval-2", occurredAt: MINUTE + 59_000 });
      const projection = EvaluationAnalyticsRollupMapProjection.create({
        store: batchWriter().store,
      });

      expect(groupKeyOf(first)).toBe(groupKeyOf(second));
      expect(projection.options.coalesceMaxBatch).toBeGreaterThan(1);
    });
  });

  describe("when two results occurred in different minutes", () => {
    /** @scenario "Results in different minutes are grouped apart" */
    it("puts them in different groups", () => {
      const first = reported({ id: "e1", evaluationId: "eval-1", occurredAt: MINUTE + 59_000 });
      const second = reported({ id: "e2", evaluationId: "eval-2", occurredAt: MINUTE + 61_000 });

      expect(groupKeyOf(first)).not.toBe(groupKeyOf(second));
    });
  });
});

describe("a coalesced batch of rollup rows", () => {
  /** The projection as the queue runs it, with the event log a duplicate check reads. */
  function definitionOver({
    store,
    history,
  }: {
    store: EvaluationAnalyticsRollupStore;
    history: Event[];
  }): MapProjectionDefinition<EvaluationAnalyticsRollupRow, Event> {
    const projection = EvaluationAnalyticsRollupMapProjection.create({ store });
    return {
      name: projection.name,
      eventTypes: projection.eventTypes,
      map: (event) => projection.map(event),
      store,
      options: { dedupeByIdempotencyKey: true },
      eventLoaderUpTo: async () => history,
    };
  }

  describe("when one project's batch is persisted", () => {
    /** @scenario "A coalesced batch is written with one insert and the tenant's retention" */
    it("writes every row with one insert at the tenant's retention", async () => {
      const { batches, store } = batchWriter();
      const events = [
        reported({ id: "e1", evaluationId: "eval-1", occurredAt: MINUTE + 1_000 }),
        reported({ id: "e2", evaluationId: "eval-2", occurredAt: MINUTE + 2_000 }),
      ];

      await new MapProjectionExecutor().executeBatch(
        definitionOver({ store, history: [] }),
        events,
        events.map(contextOf),
      );

      expect(batches).toHaveLength(1);
      expect(batches[0]?.retentionDays).toBe(90);
      expect(batches[0]?.rows).toHaveLength(2);
    });
  });

  describe("when the project's retention could not be resolved", () => {
    /** @scenario "A batch without a retention policy is stamped with the platform default" */
    it("stamps the platform default", async () => {
      const { batches, store } = batchWriter();

      await store.bulkAppend(
        [
          new EvaluationAnalyticsRollupMapProjection({ store }).mapEvaluationReported(
            reported({ id: "e1", evaluationId: "eval-1", occurredAt: MINUTE }),
          ),
        ],
        { tenantId: createTenantId(TENANT), retentionPolicy: null },
      );

      expect(batches[0]?.retentionDays).toBe(49);
    });
  });

  describe("when a batch holds a result and its redelivery", () => {
    /** @scenario "A redelivered result in a batch is counted once" */
    it("writes one row for the result", async () => {
      const { batches, store } = batchWriter();
      const first = reported({ id: "e1", evaluationId: "eval-1", occurredAt: MINUTE });
      const redelivered = reported({ id: "e1b", evaluationId: "eval-1", occurredAt: MINUTE });

      await new MapProjectionExecutor().executeBatch(
        definitionOver({ store, history: [first, redelivered] }),
        [first, redelivered],
        [first, redelivered].map(contextOf),
      );

      expect(batches).toHaveLength(1);
      expect(batches[0]?.rows).toHaveLength(1);
    });
  });
});
