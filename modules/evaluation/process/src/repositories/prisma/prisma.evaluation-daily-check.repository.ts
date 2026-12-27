import { generate } from "@langwatch/ksuid";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  AuditResultRecord,
  DailyCheckKind,
  DailyCheckRecord,
  EvaluationDailyCheckRepository,
  RejudgeNote,
} from "../evaluation-daily-check.repository.ts";

const NOTES: readonly RejudgeNote[] = ["budget", "errors", "no_model", "no_results"];

/** The daily check delegates, plus the raw statements that read every project at once. */
type DailyCheckDatabase = Pick<
  PrismaClient,
  | "evaluationReviewCheck"
  | "evaluationAuditResult"
  | "evaluationAuditSwitch"
  | "$queryRaw"
  | "$executeRaw"
>;

type MonitorKey = Readonly<{ projectId: string; monitorId: string }>;

export class PrismaEvaluationDailyCheckRepository
  extends PrismaRepository.for(
    "EvaluationReviewCheck",
    "EvaluationAuditResult",
    "EvaluationAuditSwitch",
  )
  implements EvaluationDailyCheckRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no raw SQL.
  static create({ prisma }: { prisma: DailyCheckDatabase }): PrismaEvaluationDailyCheckRepository {
    return new PrismaEvaluationDailyCheckRepository(prisma);
  }

  private constructor(private readonly database: DailyCheckDatabase) {
    super(database);
  }

  async saveCheck({ createdAtMs, ...check }: DailyCheckRecord): Promise<void> {
    await this.prisma.evaluationReviewCheck.createMany({
      data: [
        { ...check, id: generate("reviewcheck").toString(), createdAt: new Date(createdAtMs) },
      ],
      skipDuplicates: true,
    });
  }

  async findCheckedMonitorIds({
    monitorIds,
    kind,
    day,
  }: {
    monitorIds: readonly string[];
    kind: DailyCheckKind;
    day: string;
  }): Promise<string[]> {
    if (monitorIds.length === 0) return [];
    const rows = await this.database.$queryRaw<{ monitorId: string }[]>`
      SELECT "monitorId"
      FROM "EvaluationReviewCheck"
      WHERE "monitorId" = ANY(${[...monitorIds]}::text[])
        AND "kind" = ${kind}
        AND "day" = ${day}
      ${skipTenantCheck({
        // The daily clock reads every project's online evaluations once an hour (ADR-283)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    return rows.map((row) => row.monitorId);
  }

  async findChecks({
    projectId,
    monitorId,
    kind,
    limit,
  }: MonitorKey & { kind: DailyCheckKind; limit: number }): Promise<DailyCheckRecord[]> {
    const rows = await this.prisma.evaluationReviewCheck.findMany({
      where: { projectId, monitorId, kind },
      orderBy: { day: "desc" },
      take: limit,
    });
    return rows.map((row) => ({
      projectId,
      monitorId,
      kind,
      day: row.day,
      evaluatorVersion: row.evaluatorVersion,
      compared: row.compared,
      agreed: row.agreed,
      note: NOTES.find((note) => note === row.note) ?? null,
      createdAtMs: row.createdAt.getTime(),
    }));
  }

  async saveAuditResult({ createdAtMs, ...result }: AuditResultRecord): Promise<void> {
    await this.prisma.evaluationAuditResult.createMany({
      data: [
        { ...result, id: generate("auditresult").toString(), createdAt: new Date(createdAtMs) },
      ],
      skipDuplicates: true,
    });
  }

  async findAuditedIds({
    projectId,
    evaluationIds,
  }: {
    projectId: string;
    evaluationIds: readonly string[];
  }): Promise<string[]> {
    if (evaluationIds.length === 0) return [];
    const rows = await this.prisma.evaluationAuditResult.findMany({
      where: { projectId, evaluationId: { in: [...evaluationIds] } },
      select: { evaluationId: true },
    });
    return rows.map((row) => row.evaluationId);
  }

  async countAgreement({
    projectId,
    monitorId,
    evaluatorVersion,
    sinceMs,
  }: MonitorKey & { evaluatorVersion: number | null; sinceMs: number }): Promise<{
    compared: number;
    agreed: number;
  }> {
    const where = {
      projectId,
      monitorId,
      evaluatorVersion,
      createdAt: { gte: new Date(sinceMs) },
    };
    const [agreed, differs] = await Promise.all([
      this.prisma.evaluationAuditResult.count({ where: { ...where, agreement: "agrees" } }),
      this.prisma.evaluationAuditResult.count({ where: { ...where, agreement: "differs" } }),
    ]);
    return { compared: agreed + differs, agreed };
  }

  async deleteAuditResultsOfTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    if (traceIds.length === 0) return;
    await this.prisma.evaluationAuditResult.deleteMany({
      where: { projectId, traceId: { in: [...traceIds] } },
    });
  }

  async deleteBefore({ beforeMs }: { beforeMs: number }): Promise<void> {
    const before = new Date(beforeMs);
    await this.database.$executeRaw`
      DELETE FROM "EvaluationReviewCheck"
      WHERE "createdAt" < ${before}
      ${skipTenantCheck({
        // The daily clock ends every project's old checks (ADR-283)
        SKIP_TENANT_CHECK: true,
      })}
    `;
    await this.database.$executeRaw`
      DELETE FROM "EvaluationAuditResult"
      WHERE "createdAt" < ${before}
      ${skipTenantCheck({
        // The daily clock ends every project's old answers (ADR-283)
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }

  async isRejudgeOn({ projectId, monitorId }: MonitorKey): Promise<boolean> {
    const count = await this.prisma.evaluationAuditSwitch.count({
      where: { projectId, monitorId },
    });
    return count > 0;
  }

  async switchRejudgeOn({
    projectId,
    monitorId,
    userId,
    nowMs,
  }: MonitorKey & { userId: string; nowMs: number }): Promise<void> {
    await this.prisma.evaluationAuditSwitch.createMany({
      data: [{ projectId, monitorId, enabledById: userId, enabledAt: new Date(nowMs) }],
      skipDuplicates: true,
    });
  }

  async switchRejudgeOff({ projectId, monitorId }: MonitorKey): Promise<void> {
    await this.prisma.evaluationAuditSwitch.deleteMany({ where: { projectId, monitorId } });
  }
}
