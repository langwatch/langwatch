/**
 * @vitest-environment node
 * The backfill store's contract, run against the memory twin always and the Postgres one when
 * `LANGWATCH_TEST_DATABASE_URL` names a test database. ADR-277.
 */
import { randomUUID } from "node:crypto";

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
import { afterAll, describe, expect, it } from "vitest";

import type {
  BackfillPlan,
  EvaluationBackfillRepository,
} from "../evaluation-backfill.repository.ts";
import { MemoryEvaluationBackfillRepository } from "../memory/memory.evaluation-backfill.repository.ts";
import { PrismaEvaluationBackfillRepository } from "../prisma/prisma.evaluation-backfill.repository.ts";

const DAY_MS = 24 * 3_600_000;
const START = Date.parse("2026-12-18T09:00:00.000Z");

type Backend = Readonly<{ repository: () => EvaluationBackfillRepository; projectId: string }>;

function contractCases({ repository, projectId }: Backend): void {
  const planOf = (input: Partial<BackfillPlan> = {}): BackfillPlan => ({
    id: `backfill-${randomUUID()}`,
    projectId,
    monitorId: `monitor-${randomUUID()}`,
    evaluatorVersion: 3,
    monitorRevisionMs: START - DAY_MS,
    fromMs: START - 30 * DAY_MS,
    toMs: START - 600_000,
    expected: 260,
    limitUsd: 5,
    createdById: "user-ana",
    createdAtMs: START,
    ...input,
  });

  /** @scenario "The memory and Postgres backfill stores answer alike" */
  it("runs one backfill per evaluation, adds up what settles and starts anew once it ended", async () => {
    const first = planOf();
    const second = planOf({ monitorId: first.monitorId, createdAtMs: START + 60_000 });
    const key = { projectId, id: first.id };
    expect(await repository().create(first)).toBe(true);
    expect(await repository().create(second)).toBe(false);

    await repository().advance({
      ...key,
      cursor: { occurredAt: START - DAY_MS, traceId: "t-9" },
      readAll: false,
      page: { checked: 500, matched: 40, alreadyJudged: 10, sent: 30 },
      nowMs: START + 1_000,
    });
    await repository().settle({ ...key, outcome: "judged", costUsd: 0.25, nowMs: START + 2_000 });
    await repository().settle({ ...key, outcome: "failed", costUsd: 0, nowMs: START + 3_000 });
    await repository().settle({ ...key, outcome: "failed", costUsd: 0.5, nowMs: START + 4_000 });
    await repository().addSpend({ ...key, costUsd: 0.25, nowMs: START + 4_500 });
    const [running] = await repository().find(key);

    expect(running).toMatchObject({
      ...first,
      status: "running",
      cursor: { occurredAt: START - DAY_MS, traceId: "t-9" },
      checked: 500,
      matched: 40,
      alreadyJudged: 10,
      sent: 30,
      judged: 1,
      failed: 2,
      skipped: 0,
      errorStreak: 2,
      spentUsd: 1,
      progressedAtMs: START + 4_500,
      finishedAtMs: null,
    });

    const end = { ...key, status: "stopped", reason: "budget", nowMs: START + 5_000 } as const;
    expect(await repository().end({ ...end, detail: "Team monthly" })).toBe(true);
    expect(await repository().end({ ...end, reason: "user" })).toBe(false);
    const [late] = await repository().settle({
      ...key,
      outcome: "skipped",
      costUsd: 0,
      nowMs: START + 6_000,
    });

    expect(late).toMatchObject({
      status: "stopped",
      stopReason: "budget",
      stopDetail: "Team monthly",
      finishedAtMs: START + 5_000,
      skipped: 1,
      errorStreak: 0,
    });
    expect(await repository().create(second)).toBe(true);
    const latest = await repository().findLatest({ projectId, monitorId: first.monitorId });
    expect(latest.map((row) => row.id)).toEqual([second.id]);
  });

  it("lists the running backfills only, and moves no backfill that ended", async () => {
    const done = planOf();
    const running = planOf({ createdAtMs: START - 1_000 });
    await repository().create(done);
    await repository().create(running);
    await repository().end({
      projectId,
      id: done.id,
      status: "done",
      reason: null,
      nowMs: START,
    });
    await repository().advance({
      projectId,
      id: done.id,
      cursor: { occurredAt: START, traceId: "t-1" },
      readAll: true,
      page: { checked: 1, matched: 1, alreadyJudged: 0, sent: 1 },
      nowMs: START,
    });

    const listed = (await repository().findRunning({ limit: 1_000 })).map((row) => row.id);

    expect(listed).toContain(running.id);
    expect(listed).not.toContain(done.id);
    const [ended] = await repository().find({ projectId, id: done.id });
    expect(ended).toMatchObject({ status: "done", stopReason: null, sent: 0, cursor: null });
  });

  it("stops a done backfill only for a trace that was still out", async () => {
    const plan = planOf();
    const key = { projectId, id: plan.id };
    const stop = { ...key, status: "stopped", reason: "errors", nowMs: START } as const;
    await repository().create(plan);
    await repository().end({ ...key, status: "done", reason: null, nowMs: START });

    expect(await repository().end(stop)).toBe(false);
    expect(await repository().end({ ...stop, stopsDone: true })).toBe(true);
    expect(await repository().end({ ...stop, stopsDone: true, reason: "budget" })).toBe(false);

    const [row] = await repository().find(key);
    expect(row).toMatchObject({ status: "stopped", stopReason: "errors" });
  });
}

describe("given the memory backfill store", () => {
  const repository = MemoryEvaluationBackfillRepository.create();

  contractCases({ repository: () => repository, projectId: "project-1" });
});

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

describe.skipIf(!databaseUrl)("given the Postgres backfill store", () => {
  const projectId = `project-backfill-${randomUUID()}`;

  afterAll(async () => {
    try {
      await cleanupTestRows(database(), [["onlineEvaluationBackfill", { projectId }]]);
    } finally {
      await connection?.closeOnce();
    }
  });

  contractCases({
    repository: () => PrismaEvaluationBackfillRepository.create({ prisma: database() }),
    projectId,
  });
});
