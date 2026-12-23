import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * An online run writes the UTC day it started into its cost row, which the previous release seeds
 * its daily cap from after a rollback. Real execution outcome, real Postgres ledger. ADR-275.
 * @see modules/evaluation/specs/online-evaluation-budgets.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowEpochMs } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EvaluationCostService } from "../features/execution/services/evaluation-cost.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionReceiptService } from "../features/execution/services/evaluation-execution-receipt.service.ts";
import { PrismaEvaluationCostRepository } from "../repositories/prisma/prisma.evaluation-cost.repository.ts";
import { spendDayOf } from "../rules/online-evaluation-budget.rules.ts";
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

describe.skipIf(!databaseUrl)("an online run's cost row", () => {
  const namespace = `evaluation-cap-day-${randomUUID()}`;
  let projectId = "";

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
  });

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [
        ["cost", { projectId }],
        ["project", { id: projectId }],
        ["team", { slug: namespace }],
        ["organization", { slug: namespace }],
      ]);
    } finally {
      await connection?.closeOnce();
    }
  });

  /** The real outcome path for one monitor, its cost rows in Postgres. */
  function runs(monitorId: string, dailyCapUsd: number | null) {
    const costs = PrismaEvaluationCostRepository.create({ prisma: database() });
    const deps = buildExecutionDeps({
      monitor: buildMonitor({ id: monitorId, executionMode: "ON_MESSAGE", dailyCapUsd }),
    });
    const intent = EvaluationExecutionIntentService.create({
      ...deps,
      executionReceipt: EvaluationExecutionReceiptService.create({
        execution: { execute: async () => JUDGED },
        costs: EvaluationCostService.create({ repository: costs }),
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

  /** @scenario "The previous release's daily cap can still be seeded after a rollback" */
  it.each([
    ["a capped", 1],
    ["an uncapped", null],
  ])("names the day %s evaluation's run started", async (_, dailyCapUsd) => {
    const monitorId = `monitor-${randomUUID()}`;
    const { day } = spendDayOf(nowEpochMs());

    await runs(monitorId, dailyCapUsd)(`evaluation-${randomUUID()}`);

    expect(await capDaysOf(monitorId)).toEqual([day]);
  });
});
