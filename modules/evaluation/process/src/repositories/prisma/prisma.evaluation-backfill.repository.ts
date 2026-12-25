import {
  type OnlineEvaluationBackfillStatus,
  onlineEvaluationBackfillStatusSchema,
  onlineEvaluationBackfillStopReasonSchema,
} from "@langwatch/evaluation-contract";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import { isUniqueConstraintError } from "@langwatch/prisma-client/errors";
import type { OnlineEvaluationBackfill, PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  BackfillKey,
  BackfillPlan,
  BackfillRecord,
  EvaluationBackfillRepository,
} from "../evaluation-backfill.repository.ts";

function statusOf(value: string): OnlineEvaluationBackfillStatus {
  return onlineEvaluationBackfillStatusSchema.catch("stopped").parse(value);
}

function recordOf(row: OnlineEvaluationBackfill): BackfillRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    monitorId: row.monitorId,
    evaluatorVersion: row.evaluatorVersion,
    monitorRevisionMs: row.monitorRevision.getTime(),
    fromMs: row.fromAt.getTime(),
    toMs: row.toAt.getTime(),
    expected: row.expected,
    limitUsd: row.limitUsd,
    createdById: row.createdById,
    createdAtMs: row.createdAt.getTime(),
    status: statusOf(row.status),
    stopReason: onlineEvaluationBackfillStopReasonSchema
      .nullable()
      .catch(null)
      .parse(row.stopReason),
    stopDetail: row.stopDetail,
    cursor:
      row.cursorAt === null
        ? null
        : { occurredAt: row.cursorAt.getTime(), traceId: row.cursorTraceId ?? "" },
    readAll: row.readAll,
    checked: row.checked,
    matched: row.matched,
    alreadyJudged: row.alreadyJudged,
    sent: row.sent,
    judged: row.judged,
    skipped: row.skipped,
    failed: row.failed,
    errorStreak: row.errorStreak,
    spentUsd: row.spentUsd,
    progressedAtMs: row.progressedAt.getTime(),
    finishedAtMs: row.finishedAt?.getTime() ?? null,
  };
}

/** The backfill delegate, plus the raw conditional writes on a row. */
type BackfillDatabase = Pick<
  PrismaClient,
  "onlineEvaluationBackfill" | "$queryRaw" | "$executeRaw"
>;

export class PrismaEvaluationBackfillRepository
  extends PrismaRepository.for("OnlineEvaluationBackfill")
  implements EvaluationBackfillRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no raw SQL.
  static create({ prisma }: { prisma: BackfillDatabase }): PrismaEvaluationBackfillRepository {
    return new PrismaEvaluationBackfillRepository(prisma);
  }

  private constructor(private readonly database: BackfillDatabase) {
    super(database);
  }

  async create(plan: BackfillPlan): Promise<boolean> {
    const startedAt = new Date(plan.createdAtMs);
    try {
      await this.prisma.onlineEvaluationBackfill.create({
        data: {
          id: plan.id,
          projectId: plan.projectId,
          monitorId: plan.monitorId,
          runningMonitorId: plan.monitorId,
          evaluatorVersion: plan.evaluatorVersion,
          monitorRevision: new Date(plan.monitorRevisionMs),
          fromAt: new Date(plan.fromMs),
          toAt: new Date(plan.toMs),
          status: "running",
          expected: plan.expected,
          limitUsd: plan.limitUsd,
          createdById: plan.createdById,
          createdAt: startedAt,
          progressedAt: startedAt,
        },
      });
      return true;
    } catch (error) {
      if (isUniqueConstraintError(error)) return false;
      throw error;
    }
  }

  async find({ projectId, id }: BackfillKey): Promise<BackfillRecord[]> {
    const rows = await this.prisma.onlineEvaluationBackfill.findMany({ where: { projectId, id } });
    return rows.map(recordOf);
  }

  async findLatest({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<BackfillRecord[]> {
    const rows = await this.prisma.onlineEvaluationBackfill.findMany({
      where: { projectId, monitorId },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    return rows.map(recordOf);
  }

  async findRunning({ limit }: { limit: number }): Promise<BackfillKey[]> {
    return this.database.$queryRaw<BackfillKey[]>`
      SELECT "projectId", "id"
      FROM "OnlineEvaluationBackfill"
      WHERE "runningMonitorId" IS NOT NULL
      ORDER BY "createdAt" ASC
      LIMIT ${limit}
      ${skipTenantCheck({
        // The clock reads every project's running backfills once a minute (ADR-277)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async advance({
    cursor,
    readAll,
    page,
    nowMs,
    projectId,
    id,
  }: Parameters<EvaluationBackfillRepository["advance"]>[0]): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "OnlineEvaluationBackfill"
      SET "cursorAt" = ${new Date(cursor.occurredAt)}, "cursorTraceId" = ${cursor.traceId},
        "readAll" = ${readAll}, "checked" = "checked" + ${page.checked},
        "matched" = "matched" + ${page.matched},
        "alreadyJudged" = "alreadyJudged" + ${page.alreadyJudged},
        "sent" = "sent" + ${page.sent}, "progressedAt" = ${new Date(nowMs)}
      WHERE "projectId" = ${projectId} AND "id" = ${id} AND "status" = 'running'
    `;
  }

  async settle({
    outcome,
    costUsd,
    nowMs,
    projectId,
    id,
  }: Parameters<EvaluationBackfillRepository["settle"]>[0]): Promise<BackfillRecord[]> {
    const [judged, skipped, failed] = [
      Number(outcome === "judged"),
      Number(outcome === "skipped"),
      Number(outcome === "failed"),
    ];
    const rows = await this.database.$queryRaw<OnlineEvaluationBackfill[]>`
      UPDATE "OnlineEvaluationBackfill"
      SET "judged" = "judged" + ${judged}, "skipped" = "skipped" + ${skipped},
        "failed" = "failed" + ${failed},
        "errorStreak" = CASE WHEN ${failed}::int = 1 THEN "errorStreak" + 1 ELSE 0 END,
        "spentUsd" = "spentUsd" + ${costUsd}, "progressedAt" = ${new Date(nowMs)}
      WHERE "projectId" = ${projectId} AND "id" = ${id}
      RETURNING *
    `;
    return rows.map(recordOf);
  }

  async addSpend({
    costUsd,
    nowMs,
    projectId,
    id,
  }: Parameters<EvaluationBackfillRepository["addSpend"]>[0]): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "OnlineEvaluationBackfill"
      SET "spentUsd" = "spentUsd" + ${costUsd}, "progressedAt" = ${new Date(nowMs)}
      WHERE "projectId" = ${projectId} AND "id" = ${id}
    `;
  }

  async end({
    status,
    reason,
    detail,
    stopsDone = false,
    nowMs,
    projectId,
    id,
  }: Parameters<EvaluationBackfillRepository["end"]>[0]): Promise<boolean> {
    const ended = await this.database.$executeRaw`
      UPDATE "OnlineEvaluationBackfill"
      SET "status" = ${status}, "stopReason" = ${reason}, "stopDetail" = ${detail ?? null},
        "runningMonitorId" = NULL, "finishedAt" = ${new Date(nowMs)}
      WHERE "projectId" = ${projectId} AND "id" = ${id}
        AND ("status" = 'running' OR (${stopsDone}::boolean AND "status" = 'done'))
    `;
    return ended === 1;
  }
}
