import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * An online run writes the day its daily cap counts it toward into its cost row, and a seed
 * reads that row. Real execution outcome, real Postgres ledger, real Redis counter. ADR-241.
 * @see modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  RecordEvaluationLifecycleCompletedCommandData,
  RecordEvaluationRanCommandData,
  RecordMonitorErrorRateExceededCommandData,
  RecordOnlineEvaluationCappedCommandData,
  RecordBatchWindowSettledCommandData,
  RecordTraceRowsErasedCommandData,
  RecordTraceRowsEraseFailedCommandData,
} from "../eventing/evaluation-lifecycle.events.ts";
import { EvaluationCostService } from "../features/execution/services/evaluation-cost.service.ts";
import { EvaluationDailyCapService } from "../features/execution/services/evaluation-daily-cap.service.ts";
import { EvaluationEditorFlagService } from "../features/execution/services/evaluation-editor-flag.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionReceiptService } from "../features/execution/services/evaluation-execution-receipt.service.ts";
import { PrismaEvaluationCostRepository } from "../repositories/prisma/prisma.evaluation-cost.repository.ts";
import { RedisEvaluationDailySpendRepository } from "../repositories/redis/redis.evaluation-daily-spend.repository.ts";
import { dailyCapDayOf, toNanoUsd } from "../rules/evaluation-daily-cap.rules.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const JUDGED: EvaluationExecutionResult = {
  status: "processed",
  score: 1,
  passed: true,
  cost: { amount: 0.3, currency: "USD" },
};

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("evaluation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

function recorder<Payload>(): EventingCommandSender<Payload> {
  return {
    send: async () => {},
    sendBatch: async () => {},
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

describe.skipIf(!databaseUrl || !redisUrl)(
  "an online run's cost row and the daily cap seed",
  () => {
    const namespace = `evaluation-cap-day-${randomUUID()}`;
    let projectId = "";
    let redis: RedisConnection;

    beforeAll(async () => {
      const organization = await database().organization.create({
        data: { name: namespace, slug: namespace },
      });
      const team = await database().team.create({
        data: { name: namespace, slug: namespace, organizationId: organization.id },
      });
      const project = await database().project.create({
        data: {
          name: namespace,
          slug: namespace,
          apiKey: namespace,
          teamId: team.id,
          language: "typescript",
          framework: "other",
        },
        select: { id: true },
      });
      projectId = project.id;
      redis = new RedisConnectionService().connect({
        url: redisUrl,
        clusterEndpoints: undefined,
        dbIndex: undefined,
      })!;
    });

    afterAll(async () => {
      const keys = await redis?.keys(`evaluation:daily_spend:{${projectId}:*`);
      if (keys?.length) await redis.del(...keys);
      await redis?.quit();
      await cleanupTestRows(database(), [
        ["cost", { projectId }],
        ["project", { id: projectId }],
        ["team", { slug: namespace }],
        ["organization", { slug: namespace }],
      ]);
    });

    /** The real outcome path for one monitor: cost rows in Postgres, holds in Redis. */
    function runs(monitorId: string, dailyCapUsd: number | null) {
      const costs = PrismaEvaluationCostRepository.create({ prisma: database() });
      const lifecycle = EvaluationLifecycleService.create();
      lifecycle.connect({
        recordEvaluationRan: recorder<RecordEvaluationRanCommandData>(),
        recordEvaluationLifecycleCompleted:
          recorder<RecordEvaluationLifecycleCompletedCommandData>(),
        recordMonitorErrorRateExceeded: recorder<RecordMonitorErrorRateExceededCommandData>(),
        recordOnlineEvaluationCapped: recorder<RecordOnlineEvaluationCappedCommandData>(),
        recordTraceRowsErased: recorder<RecordTraceRowsErasedCommandData>(),
        recordBatchWindowSettled: recorder<RecordBatchWindowSettledCommandData>(),
        recordTraceRowsEraseFailed: recorder<RecordTraceRowsEraseFailedCommandData>(),
      });
      const deps = buildExecutionDeps({
        monitor: buildMonitor({ id: monitorId, executionMode: "ON_MESSAGE", dailyCapUsd }),
      });
      const intent = EvaluationExecutionIntentService.create({
        ...deps,
        executionReceipt: EvaluationExecutionReceiptService.create({
          execution: { execute: async () => JUDGED },
          costs: EvaluationCostService.create({ repository: costs }),
        }),
        dailyCap: EvaluationDailyCapService.create({
          spend: RedisEvaluationDailySpendRepository.create({ redis }),
          costs,
          lifecycle,
          editorFlag: EvaluationEditorFlagService.create({
            flags: { isEnabled: async () => true },
            projects: { findOrganizationId: async () => "organization-test" },
          }),
        }),
      });
      return (evaluationId: string) =>
        intent.handle(
          buildExecuteCommand({ tenantId: projectId, evaluatorId: monitorId, evaluationId }),
        );
    }

    async function capDaysOf(monitorId: string): Promise<unknown[]> {
      const rows = await database().cost.findMany({
        where: { projectId, referenceId: monitorId },
        select: { extraInfo: true },
      });
      return rows.map((row) => (row.extraInfo as Record<string, unknown>).daily_cap_day);
    }

    async function totalsOf(monitorId: string, day: string): Promise<Record<string, string>> {
      return redis.hgetall(`evaluation:daily_spend:{${projectId}:${monitorId}:${day}}:totals`);
    }

    async function loseCounter(monitorId: string): Promise<void> {
      const keys = await redis.keys(`evaluation:daily_spend:{${projectId}:${monitorId}:*`);
      if (keys.length) await redis.del(...keys);
    }

    describe("when a capped monitor's run is judged", () => {
      /** @scenario "A run held before midnight counts toward the day it was held" */
      it("writes the hold's day into its cost row, and a lost counter is seeded from it", async () => {
        const monitorId = `monitor-capped-${randomUUID()}`;
        const evaluate = runs(monitorId, 1);
        const day = dailyCapDayOf(nowEpochMs()).day;

        await evaluate(`evaluation-${randomUUID()}`);

        expect(await capDaysOf(monitorId)).toEqual([day]);
        expect(await totalsOf(monitorId, day)).toEqual({
          spent: String(toNanoUsd(0.3)),
          calls: "1",
        });

        await loseCounter(monitorId);
        await evaluate(`evaluation-${randomUUID()}`);

        expect(await totalsOf(monitorId, day)).toEqual({
          spent: String(toNanoUsd(0.6)),
          calls: "2",
        });
      });
    });

    describe("when a monitor without a cap runs and a cap is set later that day", () => {
      /** @scenario "A missing counter is seeded from the day's cost rows" */
      it("writes the day the run started, and the first capped run seeds from it", async () => {
        const monitorId = `monitor-uncapped-${randomUUID()}`;
        const day = dailyCapDayOf(nowEpochMs()).day;

        await runs(monitorId, null)(`evaluation-${randomUUID()}`);

        expect(await capDaysOf(monitorId)).toEqual([day]);
        expect(await totalsOf(monitorId, day)).toEqual({});

        await runs(monitorId, 1)(`evaluation-${randomUUID()}`);

        expect(await totalsOf(monitorId, day)).toEqual({
          spent: String(toNanoUsd(0.6)),
          calls: "2",
        });
      });
    });
  },
);
