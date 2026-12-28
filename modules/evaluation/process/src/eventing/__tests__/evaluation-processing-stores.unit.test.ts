import type {
  AnalyticsEvaluationUpsertInput,
  AnalyticsEvaluationRollupAppendInput,
} from "@langwatch/analytics-contract";
import { projectIdsReadBy } from "@langwatch/authorization";
import type { EvaluationRunData, UpsertEvaluationRunCommand } from "@langwatch/evaluation-contract";
import { createTenantId, type ProjectionStoreContext } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { createEvaluationReportedEvent } from "../../__tests__/eventing/fixtures/evaluation-events.fixtures.ts";
import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import type { EvaluationRunProjectionRepository } from "../../repositories/evaluation-run-projection.repository.ts";
import type { TraceRunsErasure } from "../../repositories/evaluation.repository.ts";
import { MemoryEvaluationAnalyticsFoldCacheRepository } from "../../repositories/memory/memory.evaluation.repositories.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import { EvaluationAnalyticsFoldProjection } from "../evaluation-analytics-fold.projection.ts";
import {
  EvaluationProcessingStoresAdapter,
  type EvaluationAnalyticsWrites,
} from "../evaluation-processing-stores.pipeline.ts";
import { EvaluationRunFoldProjection } from "../evaluation-run.projection.ts";

const TENANT = "project-1";
const context: ProjectionStoreContext = {
  aggregateId: "evaluation-1",
  tenantId: createTenantId(TENANT),
};

const run: EvaluationRunData = {
  evaluationId: "evaluation-1",
  evaluatorId: "evaluator-1",
  evaluatorType: "langevals/exact_match",
  evaluatorName: "Exact match",
  traceId: "trace-1",
  isGuardrail: false,
  status: "processed",
  score: 1,
  passed: true,
  label: null,
  details: null,
  inputs: null,
  error: null,
  errorDetails: null,
  createdAt: 1,
  updatedAt: 2,
  LastEventOccurredAt: 2,
  archivedAt: null,
  scheduledAt: 1,
  startedAt: 1,
  completedAt: 2,
  costId: null,
};

function storesReading(defaultRetentionDays: () => number) {
  const erasedTraces = new ErasedTraces();
  const erasures: TraceRunsErasure[] = [];
  const runs: UpsertEvaluationRunCommand[] = [];
  const authorizeFoldRead = vi.fn(async ({ projectId }: { projectId: string }) =>
    ownProof({ projectId }),
  );
  const findRunByEvaluationId = vi.fn<EvaluationRunProjectionRepository["findRunByEvaluationId"]>(
    async () => run,
  );
  const analytics: AnalyticsEvaluationUpsertInput[] = [];
  const rollups: AnalyticsEvaluationRollupAppendInput[] = [];
  const stores = EvaluationProcessingStoresAdapter.create({
    runs: createApiFixture<EvaluationRunProjectionRepository>({
      upsertRun: async (input) => {
        runs.push(input);
      },
      upsertRuns: async (inputs) => {
        runs.push(...inputs);
      },
      findRunByEvaluationId,
    }),
    analytics: createApiFixture<EvaluationAnalyticsWrites>({
      upsertEvaluationAnalytics: async (input) => {
        analytics.push(input);
      },
      upsertEvaluationAnalyticsBatch: async (inputs) => {
        analytics.push(...inputs);
      },
      appendEvaluationAnalyticsRollup: async (input) => {
        rollups.push(input);
      },
      appendEvaluationAnalyticsRollupBatch: async ({ rows, retentionDays }) => {
        rollups.push(...rows.map((row) => ({ row, retentionDays })));
      },
    }),
    analyticsFoldCache: MemoryEvaluationAnalyticsFoldCacheRepository.create(),
    defaultRetentionDays,
    tenantRetention: { resolve: async () => null },
    authorizeFoldRead,
    erasedTraces: EvaluationErasedTraceService.create({ traces: erasedTraces.api }),
    eraseTraces: async (input) => {
      erasures.push(input);
    },
  }).buildStores();

  return {
    stores,
    runs,
    erasures,
    analytics,
    erasedTraces,
    authorizeFoldRead,
    findRunByEvaluationId,
  };
}

describe("given evaluation's run fold store", () => {
  describe("when it reads a run back during a fold", () => {
    it("reads through an own-only proof minted for the context's tenant, never a bare tenant id", async () => {
      const { stores, authorizeFoldRead, findRunByEvaluationId } = storesReading(() => 30);

      await expect(
        stores.evalRunStore.get("evaluation-1", { ...context, eventId: "event-1" }),
      ).resolves.toEqual({ kind: "folded", state: run });

      expect(authorizeFoldRead).toHaveBeenCalledWith({
        projectId: TENANT,
        purpose: { kind: "event", eventId: "event-1" },
      });
      const lookup = findRunByEvaluationId.mock.calls[0]?.[0];
      expect(lookup).not.toHaveProperty("tenantId");
      expect(lookup?.evaluationId).toBe("evaluation-1");
      expect(lookup && projectIdsReadBy(lookup.authorization)).toEqual([TENANT]);
    });
  });
});

/** A reported result of the given origin, under the id every event here shares; audits fail. */
function reportedAs({ origin, at }: { origin: "audit" | "backfill" | "online"; at: number }) {
  const reported = createEvaluationReportedEvent({
    tenantId: TENANT,
    occurredAt: at,
    status: "processed",
    passed: origin !== "audit",
  });
  return { ...reported, data: { ...reported.data, origin } };
}

describe("given evaluation's run fold and a reported result", () => {
  const folded = async (origin: "audit" | "backfill") => {
    const { stores, runs } = storesReading(() => 30);
    const fold = EvaluationRunFoldProjection.create({ store: stores.evalRunStore });
    const event = reportedAs({ origin, at: 1_000 });
    // What a replay does: it applies every event, the ones the live enqueue declines included.
    const state = fold.apply(fold.init(), event);
    await stores.evalRunStore.store(state, context);
    await stores.evalRunStore.storeBatch?.([{ state, context }]);
    return { queued: fold.options.enqueue?.filter?.(event), runs: runs.map(({ data }) => data) };
  };

  describe("when the result is an audit", () => {
    /** @scenario "An audit result writes no row in evaluation_runs" */
    it("queues no job, and a replay over it writes no run", async () => {
      await expect(folded("audit")).resolves.toEqual({ queued: false, runs: [] });
    });
  });

  describe("when the result is a backfill", () => {
    /** @scenario "A backfill result is stored like an online one" */
    it("queues its job and writes its run", async () => {
      const { queued, runs } = await folded("backfill");

      expect(queued).toBe(true);
      expect(runs[0]).toMatchObject({ evaluationId: "eval-1", origin: "backfill" });
    });
  });
});

describe("given a stored result and an audit reported under its id", () => {
  describe("when a replay folds both", () => {
    /** @scenario "An audit result sent under a stored result's id leaves that result alone" */
    it("keeps the verdict and the time of the stored result", () => {
      const store = { store: async () => {}, get: async () => ({ kind: "empty" as const }) };
      const online = reportedAs({ origin: "online", at: 1_000 });
      const audit = reportedAs({ origin: "audit", at: 9_000 });
      const runFold = EvaluationRunFoldProjection.create({ store });
      const analyticsFold = EvaluationAnalyticsFoldProjection.create({ store });
      const run = runFold.apply(runFold.init(), online);
      const row = analyticsFold.apply(analyticsFold.init(), online);

      expect(run).toMatchObject({ passed: true, LastEventOccurredAt: 1_000 });
      expect(runFold.apply(run, audit)).toEqual(run);
      expect(analyticsFold.apply(row, audit)).toEqual(row);
    });
  });
});

describe("given evaluation's analytics fold and a reported result", () => {
  const folded = async (origin: "audit" | "backfill") => {
    const { stores, analytics } = storesReading(() => 30);
    const fold = EvaluationAnalyticsFoldProjection.create({
      store: stores.evaluationAnalyticsStore,
    });
    const event = reportedAs({ origin, at: 1_000 });
    // What a replay does: it applies every event, the ones the live enqueue declines included.
    const state = fold.apply(fold.init(), event);
    await stores.evaluationAnalyticsStore.store(state, context);
    await stores.evaluationAnalyticsStore.storeBatch?.([{ state, context }]);
    return { queued: fold.options.enqueue?.filter?.(event), rows: analytics.map(({ row }) => row) };
  };

  describe("when the result is an audit", () => {
    /** @scenario "An audit result writes no evaluation analytics row" */
    it("queues no job, and a replay over it writes no row", async () => {
      await expect(folded("audit")).resolves.toEqual({ queued: false, rows: [] });
    });
  });

  describe("when the result is a backfill", () => {
    /** @scenario "A backfill result still counts in the charts" */
    it("queues its job and writes its row", async () => {
      const { queued, rows } = await folded("backfill");

      expect(queued).toBe(true);
      expect(rows[0]).toMatchObject({ evaluationId: "eval-1", occurredAtMs: 1_000 });
    });
  });
});

describe("given evaluation's fold stores and a trace deleted forever", () => {
  const ofTrace = (traceId: string) => ({ ...run, traceId, label: "personal data" });
  const analyticsOf = (traceId: string) => ({
    ...EvaluationAnalyticsFoldProjection.create({
      store: { store: async () => {}, get: async () => ({ kind: "empty" }) },
    }).init(),
    evaluationId: "evaluation-1",
    traceId,
    label: "personal data",
  });

  describe("when an evaluation recorded before the deletion is folded after it", () => {
    it("erases its run and event again, writes no analytics row, and keeps another trace's", async () => {
      const { stores, erasures, analytics, erasedTraces } = storesReading(() => 30);
      erasedTraces.deleteForever({ projectId: TENANT, traceId: "trace-erased" });

      for (const traceId of ["trace-erased", "trace-kept"]) {
        await stores.evalRunStore.store(ofTrace(traceId), context);
        await stores.evaluationAnalyticsStore.store(analyticsOf(traceId), context);
      }

      expect(erasures).toEqual([
        { tenantId: TENANT, traceIds: ["trace-erased"], evaluationIds: ["evaluation-1"] },
      ]);
      expect(analytics.map(({ row }) => row.traceId)).toEqual(["trace-kept"]);
    });

    it("hands the cache a state without the verdict and its label", async () => {
      const { stores, erasedTraces } = storesReading(() => 30);
      erasedTraces.deleteForever({ projectId: TENANT, traceId: "trace-erased" });

      const cached = await stores.evaluationAnalyticsStore.store(
        { ...analyticsOf("trace-erased"), score: 1, passed: true },
        context,
      );

      expect(cached).toMatchObject({ label: null, score: null, passed: null });
    });
  });
});

describe("given evaluation's fold stores built over the platform default retention", () => {
  describe("when a run and its analytics fold are written for a tenant with no override", () => {
    /** @scenario "Evaluation's fold stores stamp the platform default retention read at write time" */
    it("reads the default on each write, never while the stores are built", async () => {
      let days = 30;
      const reads: number[] = [];
      const { stores, runs, analytics } = storesReading(() => {
        reads.push(days);
        return days;
      });
      expect(reads).toEqual([]);

      days = 90;
      await stores.evalRunStore.store(run, context);
      await stores.evaluationAnalyticsStore.store(
        {
          ...EvaluationAnalyticsFoldProjection.create({
            store: { store: async () => {}, get: async () => ({ kind: "empty" }) },
          }).init(),
          evaluationId: "evaluation-1",
        },
        context,
      );

      expect(runs.map((entry) => entry.retentionDays)).toEqual([90]);
      expect(analytics.map((entry) => entry.retentionDays)).toEqual([90]);
      expect(reads).toEqual([90, 90]);
    });
  });
});
