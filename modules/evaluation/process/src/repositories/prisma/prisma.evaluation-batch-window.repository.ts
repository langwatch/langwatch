import { generate } from "@langwatch/ksuid";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import { isUniqueConstraintError } from "@langwatch/prisma-client/errors";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { BatchWindowStatus } from "../../rules/evaluation-batch.rules.ts";
import {
  BATCH_WINDOWS_ENDING_LIMIT,
  type BatchLateCursor,
  type BatchLatestEnd,
  type BatchWindowClaim,
  type BatchWindowKey,
  type BatchWindowRecord,
  type BatchWindowUnit,
  type EvaluationBatchWindowRepository,
} from "../evaluation-batch-window.repository.ts";

const STATUSES: readonly BatchWindowStatus[] = [
  "running",
  "judged",
  "capped",
  "limited",
  "failed",
  "crashed",
];

function statusOf(value: string): BatchWindowStatus {
  return STATUSES.find((status) => status === value) ?? "failed";
}

function whereOf({ projectId, monitorId, periodEndMs }: BatchWindowKey) {
  return { projectId, monitorId, periodEnd: new Date(periodEndMs) };
}

/** The columns a window record reads. */
type BatchWindowRow = {
  projectId: string;
  monitorId: string;
  periodStart: Date;
  periodEnd: Date;
  status: string;
  matched: number;
  sent: number;
  error: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  lateReadAt: Date | null;
  lateAfterTraceId: string | null;
  lateSinceAt: Date | null;
  byConversation: boolean | null;
};

function recordOf(row: BatchWindowRow): BatchWindowRecord {
  return {
    projectId: row.projectId,
    monitorId: row.monitorId,
    periodStartMs: row.periodStart.getTime(),
    periodEndMs: row.periodEnd.getTime(),
    status: statusOf(row.status),
    matched: row.matched,
    sent: row.sent,
    error: row.error,
    startedAtMs: row.startedAt.getTime(),
    finishedAtMs: row.finishedAt?.getTime() ?? null,
    lateReadAtMs: row.lateReadAt?.getTime() ?? null,
    lateCursor:
      row.lateAfterTraceId !== null && row.lateSinceAt !== null
        ? { afterTraceId: row.lateAfterTraceId, sinceMs: row.lateSinceAt.getTime() }
        : null,
    byConversation: row.byConversation,
  };
}

/** The window delegate, plus the raw reads and writes across a monitor's windows. */
type BatchWindowDatabase = Pick<
  PrismaClient,
  "onlineEvaluationBatchWindow" | "$queryRaw" | "$executeRaw"
>;

export class PrismaEvaluationBatchWindowRepository
  extends PrismaRepository.for("OnlineEvaluationBatchWindow")
  implements EvaluationBatchWindowRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no raw SQL.
  static create({
    prisma,
  }: {
    prisma: BatchWindowDatabase;
  }): PrismaEvaluationBatchWindowRepository {
    return new PrismaEvaluationBatchWindowRepository(prisma);
  }

  private constructor(private readonly database: BatchWindowDatabase) {
    super(database);
  }

  async findLatestEnds({
    monitorIds,
  }: {
    monitorIds: readonly string[];
  }): Promise<BatchLatestEnd[]> {
    if (monitorIds.length === 0) return [];
    const rows = await this.database.$queryRaw<
      {
        monitorId: string;
        periodEnd: Date;
        firstStart: Date;
        firstEnd: Date;
        firstStatus: string;
        firstError: string | null;
      }[]
    >`
      SELECT "monitorId", max("periodEnd") AS "periodEnd",
        (array_agg("periodStart" ORDER BY "periodStart", "periodEnd"))[1] AS "firstStart",
        (array_agg("periodEnd" ORDER BY "periodStart", "periodEnd"))[1] AS "firstEnd",
        (array_agg("status" ORDER BY "periodStart", "periodEnd"))[1] AS "firstStatus",
        (array_agg("error" ORDER BY "periodStart", "periodEnd"))[1] AS "firstError"
      FROM "OnlineEvaluationBatchWindow"
      WHERE "monitorId" = ANY(${[...monitorIds]}::text[])
      GROUP BY "monitorId"
      ${skipTenantCheck({
        // The batch clock reads every project's batch evaluations once a minute (ADR-261)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return rows.map((row) => ({
      monitorId: row.monitorId,
      periodEndMs: row.periodEnd.getTime(),
      earliest: {
        periodStartMs: row.firstStart.getTime(),
        periodEndMs: row.firstEnd.getTime(),
        status: statusOf(row.firstStatus),
        error: row.firstError,
      },
    }));
  }

  async claim({
    periodStartMs,
    nowMs,
    byConversation,
    ...key
  }: BatchWindowClaim): Promise<boolean> {
    try {
      await this.prisma.onlineEvaluationBatchWindow.create({
        data: {
          id: generate("batchwin").toString(),
          ...whereOf(key),
          periodStart: new Date(periodStartMs),
          status: "running",
          startedAt: new Date(nowMs),
          lateReadAt: new Date(nowMs),
          byConversation: byConversation ?? null,
        },
      });
      return true;
    } catch (error) {
      if (isUniqueConstraintError(error)) return false;
      throw error;
    }
  }

  async finish({
    status,
    matched,
    sent,
    error,
    nowMs,
    ...key
  }: BatchWindowKey & {
    status: Exclude<BatchWindowStatus, "running">;
    matched: number;
    sent: number;
    error: string | null;
    nowMs: number;
  }): Promise<void> {
    await this.prisma.onlineEvaluationBatchWindow.updateMany({
      where: whereOf(key),
      data: { status, matched, sent, error, finishedAt: new Date(nowMs) },
    });
  }

  async reclaimCrashed({
    periodStartMs,
    nowMs,
    crashError,
    byConversation,
    ...key
  }: BatchWindowClaim & { crashError: string }): Promise<boolean> {
    const claimed = await this.database.$executeRaw`
      UPDATE "OnlineEvaluationBatchWindow"
      SET "status" = 'running', "periodStart" = ${new Date(periodStartMs)},
        "startedAt" = ${new Date(nowMs)}, "finishedAt" = NULL, "error" = NULL,
        "matched" = 0, "sent" = 0, "reportedAt" = NULL, "lateReadAt" = ${new Date(nowMs)},
        "lateItems" = '{}', "lateAfterTraceId" = NULL, "lateSinceAt" = NULL,
        "byConversation" = ${byConversation ?? null}::boolean
      WHERE "projectId" = ${key.projectId}
        AND "monitorId" = ${key.monitorId}
        AND "periodEnd" = ${new Date(key.periodEndMs)}
        AND ("status" = 'crashed' OR ("status" = 'failed' AND "error" = ${crashError}))
    `;
    return claimed === 1;
  }

  async release(key: BatchWindowKey): Promise<void> {
    await this.database.$executeRaw`
      DELETE FROM "OnlineEvaluationBatchWindow"
      WHERE "projectId" = ${key.projectId}
        AND "monitorId" = ${key.monitorId}
        AND "periodEnd" = ${new Date(key.periodEndMs)}
        AND "status" = 'running'
    `;
  }

  async failStale({
    monitorIds,
    beforeMs,
    error,
    nowMs,
  }: {
    monitorIds: readonly string[];
    beforeMs: number;
    error: string;
    nowMs: number;
  }): Promise<void> {
    if (monitorIds.length === 0) return;
    await this.database.$executeRaw`
      UPDATE "OnlineEvaluationBatchWindow"
      SET "status" = 'crashed', "error" = ${error}, "finishedAt" = ${new Date(nowMs)}
      WHERE "monitorId" = ANY(${[...monitorIds]}::text[])
        AND "status" = 'running'
        AND "startedAt" < ${new Date(beforeMs)}
      ${skipTenantCheck({
        // The batch clock sweeps every project's stuck windows once a minute (ADR-261)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async findUnreported({
    monitorIds,
    finishedSinceMs,
  }: {
    monitorIds: readonly string[];
    finishedSinceMs: number;
  }): Promise<BatchWindowRecord[]> {
    if (monitorIds.length === 0) return [];
    const rows = await this.database.$queryRaw<BatchWindowRow[]>`
      SELECT "projectId", "monitorId", "periodStart", "periodEnd", "status", "matched", "sent",
        "error", "startedAt", "finishedAt", "lateReadAt", "lateAfterTraceId", "lateSinceAt",
        "byConversation"
      FROM "OnlineEvaluationBatchWindow"
      WHERE "monitorId" = ANY(${[...monitorIds]}::text[])
        AND "finishedAt" >= ${new Date(finishedSinceMs)}
        AND "reportedAt" IS NULL
      ORDER BY "periodEnd" ASC
      ${skipTenantCheck({
        // The batch clock records every project's settled windows once a minute (ADR-263)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return rows.map(recordOf);
  }

  async markReported({ nowMs, ...key }: BatchWindowKey & { nowMs: number }): Promise<void> {
    await this.prisma.onlineEvaluationBatchWindow.updateMany({
      where: whereOf(key),
      data: { reportedAt: new Date(nowMs) },
    });
  }

  async findEndingAfter({
    projectId,
    monitorId,
    afterMs,
  }: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<BatchWindowRecord[]> {
    const rows = await this.prisma.onlineEvaluationBatchWindow.findMany({
      where: { projectId, monitorId, periodEnd: { gt: new Date(afterMs) } },
      orderBy: { periodEnd: "asc" },
      omit: { lateItems: true },
      take: BATCH_WINDOWS_ENDING_LIMIT,
    });
    return rows.map(recordOf);
  }

  async markLateRead({
    projectId,
    monitorId,
    periodEndsMs,
    readAtMs,
  }: {
    projectId: string;
    monitorId: string;
    periodEndsMs: readonly number[];
    readAtMs: number;
  }): Promise<void> {
    if (periodEndsMs.length === 0) return;
    await this.prisma.onlineEvaluationBatchWindow.updateMany({
      where: { projectId, monitorId, periodEnd: { in: periodEndsMs.map((end) => new Date(end)) } },
      data: { lateReadAt: new Date(readAtMs), lateAfterTraceId: null, lateSinceAt: null },
    });
  }

  async saveLateCursor({
    cursor,
    ...key
  }: BatchWindowKey & { cursor: BatchLateCursor }): Promise<void> {
    await this.prisma.onlineEvaluationBatchWindow.updateMany({
      where: whereOf(key),
      data: { lateAfterTraceId: cursor.afterTraceId, lateSinceAt: new Date(cursor.sinceMs) },
    });
  }

  async addLateItems({
    items,
    uncounted = [],
    byConversation,
    ...key
  }: BatchWindowKey & {
    items: readonly string[];
    uncounted?: readonly string[];
    byConversation: boolean;
  }): Promise<number> {
    if (items.length + uncounted.length === 0) return 0;
    const [added] = await this.database.$queryRaw<{ count: number }[]>`
      WITH held AS (
        SELECT "id", coalesce("lateItems", '{}') AS "items"
        FROM "OnlineEvaluationBatchWindow"
        WHERE "projectId" = ${key.projectId}
          AND "monitorId" = ${key.monitorId}
          AND "periodEnd" = ${new Date(key.periodEndMs)}
        FOR UPDATE
      ), fresh AS (
        SELECT held."id", held."items" || new."items" AS "items", (
          SELECT count(*)::int FROM unnest(new."items") AS item
          WHERE NOT item = ANY(${[...uncounted]}::text[])
        ) AS "count"
        FROM held, LATERAL (
          SELECT ARRAY(
            SELECT DISTINCT item FROM unnest(${[...items, ...uncounted]}::text[]) AS item
            WHERE NOT item = ANY(held."items")
          ) AS "items"
        ) AS new
      )
      UPDATE "OnlineEvaluationBatchWindow" AS recorded
      SET "matched" = recorded."matched" + fresh."count", "sent" = recorded."sent" + fresh."count",
        "lateItems" = fresh."items",
        "byConversation" = coalesce(recorded."byConversation", ${byConversation}::boolean)
      FROM fresh
      WHERE recorded."projectId" = ${key.projectId} AND recorded."id" = fresh."id"
      RETURNING fresh."count" AS "count"
    `;
    return added?.count ?? 0;
  }

  async findLateItems(key: BatchWindowKey): Promise<string[]> {
    const [row] = await this.prisma.onlineEvaluationBatchWindow.findMany({
      where: whereOf(key),
      select: { lateItems: true },
      take: 1,
    });
    return row?.lateItems ?? [];
  }

  async findEndsWithLateItems({
    projectId,
    monitorId,
    afterMs,
  }: {
    projectId: string;
    monitorId: string;
    afterMs: number;
  }): Promise<number[]> {
    const rows = await this.prisma.onlineEvaluationBatchWindow.findMany({
      where: {
        projectId,
        monitorId,
        periodEnd: { gt: new Date(afterMs) },
        lateItems: { isEmpty: false },
      },
      orderBy: { periodEnd: "asc" },
      select: { periodEnd: true },
    });
    return rows.map(({ periodEnd }) => periodEnd.getTime());
  }

  async findUnits({
    projectId,
    monitorIds,
    afterMs,
    untilMs,
  }: {
    projectId: string;
    monitorIds: readonly string[];
    afterMs: number;
    untilMs: number;
  }): Promise<BatchWindowUnit[]> {
    if (monitorIds.length === 0) return [];
    const rows = await this.prisma.onlineEvaluationBatchWindow.findMany({
      where: {
        projectId,
        monitorId: { in: [...monitorIds] },
        periodEnd: { gt: new Date(afterMs), lte: new Date(untilMs) },
      },
      orderBy: [{ monitorId: "asc" }, { periodEnd: "asc" }],
      select: { monitorId: true, periodEnd: true, byConversation: true },
    });
    return rows.map(({ periodEnd, ...unit }) => ({ ...unit, periodEndMs: periodEnd.getTime() }));
  }

  async findRecent({
    projectId,
    monitorId,
    limit,
  }: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<BatchWindowRecord[]> {
    const rows = await this.prisma.onlineEvaluationBatchWindow.findMany({
      where: { projectId, monitorId },
      orderBy: { periodEnd: "desc" },
      omit: { lateItems: true },
      take: limit,
    });
    return rows.map(recordOf);
  }
}
