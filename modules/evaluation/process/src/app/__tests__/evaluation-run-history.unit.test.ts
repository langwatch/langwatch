import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  ClickHouseColumns,
  type ClickHouseQueryClient,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import { idIndexedClientDouble } from "@langwatch/clickhouse-client/testing";
/**
 * @vitest-environment node
 */
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi, type EvaluationRunData } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores, type ObjectStorage } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import type { RedisConnection } from "@langwatch/redis-client";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import {
  EVALUATION_ID_INDEXES,
  EVALUATION_SECOND_ID_INDEXES,
} from "../../repositories/clickhouse/clickhouse.evaluation-id-indexes.database.ts";
import { LiveEvaluationRepositories } from "../../repositories/live/live.evaluation.repositories.ts";
import { EvaluationRetentionDaysService } from "../../services/evaluation-retention-days.service.ts";
import { EVALUATION_TEST_CONFIG, installableEvaluation } from "./evaluation.fixture.ts";

const TENANT = "project-1";
const TRACE = "trace-1";
const NOW = nowInstant().epochMilliseconds;
const DAY_MS = 24 * 60 * 60 * 1000;

function run(overrides: Partial<EvaluationRunData> = {}): EvaluationRunData {
  return {
    evaluationId: "evaluation-1",
    evaluatorId: "evaluator-1",
    evaluatorType: "langevals/exact_match",
    evaluatorName: "Exact match",
    traceId: TRACE,
    isGuardrail: false,
    status: "processed",
    score: 1,
    passed: true,
    label: null,
    details: null,
    inputs: { output: "hello" },
    error: null,
    errorDetails: null,
    createdAt: NOW,
    updatedAt: NOW + 100,
    LastEventOccurredAt: NOW + 100,
    archivedAt: null,
    scheduledAt: NOW,
    startedAt: NOW + 10,
    completedAt: NOW + 90,
    costId: null,
    ...overrides,
  };
}

describe("given a process that installs the evaluation module over its repositories", () => {
  describe("when a run is upserted for a trace", () => {
    /** @scenario "An installed evaluation module reads back the runs it wrote" */
    it("reads the run back by id, by trace and among the trace's evaluations", async () => {
      const runtime = await bootInstalledProcess({
        role: "worker",
        modules: [installableEvaluation],
        config: { evaluation: EVALUATION_TEST_CONFIG },
        stores: memoryStores(),
        peers: [
          testPeer({ token: WorkflowApi, instance: createApiFixture<WorkflowApi>() }),
          testPeer({ token: TraceApi, instance: createApiFixture<TraceApi>() }),
          testPeer({ token: ModelProviderApi, instance: createApiFixture<ModelProviderApi>() }),
          testPeer({ token: FeatureFlagApi, instance: createApiFixture<FeatureFlagApi>() }),
          testPeer({ token: EvaluatorApi, instance: createApiFixture<EvaluatorApi>() }),
          testPeer({ token: MonitorApi, instance: createApiFixture<MonitorApi>() }),
          testPeer({ token: DatasetApi, instance: createApiFixture<DatasetApi>() }),
          testPeer({
            token: InstantEvalJudgeApi,
            instance: createApiFixture<InstantEvalJudgeApi>(),
          }),
          testPeer({ token: AnalyticsApi, instance: createApiFixture<AnalyticsApi>() }),
          testPeer({
            token: AuthzApi,
            instance: createApiFixture<AuthzApi>({
              authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
            }),
          }),
          testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
          testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
          testPeer({
            token: NotificationService,
            instance: createApiFixture<NotificationService>(),
          }),
          testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
          testPeer({ token: DataPrivacyApi, instance: createApiFixture<DataPrivacyApi>() }),
          testPeer({ token: EntitlementApi, instance: createApiFixture<EntitlementApi>() }),
          testPeer({ token: AnnotationApi, instance: createApiFixture<AnnotationApi>() }),
          testPeer({ token: UserApi, instance: createApiFixture<UserApi>() }),
          testPeer({
            token: DataRetentionApi,
            instance: createApiFixture<DataRetentionApi>({
              getPlatformDefaultRetentionDays: () => 30,
            }),
          }),
        ],
      });

      try {
        const app = runtime.service(EvaluationApi);
        await app.upsertRun({ tenantId: TENANT, data: run({ status: "scheduled", updatedAt: 1 }) });
        await app.upsertRun({ tenantId: TENANT, data: run() });

        await expect(
          app.getRunByEvaluationId({ tenantId: TENANT, evaluationId: "evaluation-1" }),
        ).resolves.toEqual(run());
        await expect(app.findRunsByTraceId({ tenantId: TENANT, traceId: TRACE })).resolves.toEqual([
          run(),
        ]);
        await expect(
          app.getRunByEvaluationId({ tenantId: "project-2", evaluationId: "evaluation-1" }),
        ).rejects.toMatchObject({ code: "evaluation_not_found" });
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("given the live evaluation repositories over the process's ClickHouse member", () => {
  describe("when a run is looked up for a tenant", () => {
    /** @scenario "The live tier reads run history through the process's routing ClickHouse" */
    it("names the tenant on every statement and passes only the member's settings", async () => {
      const statements: { tenantId: string; settings?: Record<string, string | number> }[] = [];
      const clickhouse = createApiFixture<ClickHouseQueryClient>({
        query: async (request) => {
          statements.push({ tenantId: request.tenantId, settings: request.settings });
          return { rows: [] };
        },
        columns: () => ClickHouseColumns.over({ read: async () => [] }),
      });
      const repositories = LiveEvaluationRepositories.create({
        prisma: createApiFixture<PrismaClient>(),
        clickhouse,
        redis: createApiFixture<RedisConnection>(),
        objectStorage: createApiFixture<ObjectStorage>(),
        config: { foldCacheTtlSeconds: 300 },
      });

      await expect(
        repositories.runs.findByTraceId({
          authorization: ownProof({ projectId: TENANT }),
          traceId: TRACE,
        }),
      ).resolves.toEqual([]);
      await expect(
        repositories.runs.getByEvaluationId({
          authorization: ownProof({ projectId: TENANT }),
          evaluationId: "evaluation-1",
          retention: EvaluationRetentionDaysService.create(
            createApiFixture<DataRetentionApi>({
              getPlatformDefaultRetentionDays: () => 30,
              getRetentionDays: async () => 30,
            }),
          ),
        }),
      ).rejects.toMatchObject({ code: "evaluation_not_found" });

      expect(statements.length).toBeGreaterThan(1);
      expect(statements.every((statement) => statement.tenantId === TENANT)).toBe(true);
    });
  });
});

describe("given the live run read over a tenant's retention from data retention", () => {
  /** The fallback probe's lower bound, after the recent-window probe misses. */
  async function fallbackFloorMs(retention: Pick<DataRetentionApi, "getRetentionDays">) {
    const probes: number[] = [];
    const repositories = LiveEvaluationRepositories.create({
      prisma: createApiFixture<PrismaClient>(),
      clickhouse: idIndexedClientDouble({
        indexes: [...EVALUATION_ID_INDEXES, ...EVALUATION_SECOND_ID_INDEXES],
        driver: {
          execute: async (request: QueryRequest) => {
            const sinceMs = request.params?.sinceMs;
            if (typeof sinceMs === "number") probes.push(sinceMs);
            return { rows: [] };
          },
        },
      }),
      redis: createApiFixture<RedisConnection>(),
      objectStorage: createApiFixture<ObjectStorage>(),
      config: { foldCacheTtlSeconds: 300 },
    });
    const before = nowInstant().epochMilliseconds;
    await expect(
      repositories.runs.getByEvaluationId({
        authorization: ownProof({ projectId: TENANT }),
        evaluationId: "evaluation-1",
        retention: EvaluationRetentionDaysService.create(
          createApiFixture<DataRetentionApi>({
            getPlatformDefaultRetentionDays: () => 30,
            getRetentionDays: retention.getRetentionDays,
          }),
        ),
      }),
    ).rejects.toMatchObject({ code: "evaluation_not_found" });
    return { before, floorMs: probes.at(-1) };
  }

  describe("when a run is looked up without its scheduled time", () => {
    /** @scenario "A run lookup without a scheduled time stops at the tenant's retention horizon" */
    it("floors the scan at the tenant's retention plus two days' margin", async () => {
      const { before, floorMs } = await fallbackFloorMs({ getRetentionDays: async () => 90 });

      expect(floorMs).toBeLessThanOrEqual(before - 92 * DAY_MS + 1_000);
      expect(floorMs).toBeGreaterThan(before - 93 * DAY_MS);
    });

    /** @scenario "A run lookup whose tenant retention cannot be read stops at the platform default" */
    it("floors the scan at the platform default when data retention refuses", async () => {
      const { before, floorMs } = await fallbackFloorMs({
        getRetentionDays: async () => {
          throw new Error("retention store unavailable");
        },
      });

      expect(floorMs).toBeLessThanOrEqual(before - 32 * DAY_MS + 1_000);
      expect(floorMs).toBeGreaterThan(before - 33 * DAY_MS);
    });
  });
});
