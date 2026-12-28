import {
  isUniqueConstraintError,
  prismaTables,
  type PrismaModelClient,
} from "@langwatch/prisma-client";
import { Temporal, toDate } from "@langwatch/time";

import {
  type PlanLimitRefusalDay,
  TracePlanLimitRefusalsRepository,
} from "../../features/ingestion/repositories/trace-plan-limit-refusals.repository.ts";

type PrismaTracePlanLimitRefusalsDatabase = PrismaModelClient<"TracePlanLimitRefusal">;

/** Racing first writers of a day: each lost race leaves the row in place for the next try. */
const UPSERT_ATTEMPTS = 3;

const dayDate = (dayStartMs: number): Date =>
  toDate(Temporal.Instant.fromEpochMilliseconds(dayStartMs));

/** Trace's plan-limit refusal counter over Postgres; every query names its project. */
export class PrismaTracePlanLimitRefusalsRepository extends TracePlanLimitRefusalsRepository {
  static readonly tables = prismaTables("TracePlanLimitRefusal");

  static create({
    prisma,
  }: {
    prisma: PrismaTracePlanLimitRefusalsDatabase;
  }): PrismaTracePlanLimitRefusalsRepository {
    return new PrismaTracePlanLimitRefusalsRepository(prisma);
  }

  private constructor(private readonly database: PrismaTracePlanLimitRefusalsDatabase) {
    super();
  }

  /**
   * Prisma's upsert reads then inserts on this compound key, so two first refusals of a day can
   * both insert; the loser retries and lands on the increment, which is atomic.
   */
  async recordRefusal({ projectId, dayStartMs }: PlanLimitRefusalDay): Promise<void> {
    const day = dayDate(dayStartMs);
    for (let attempt = 1; attempt <= UPSERT_ATTEMPTS; attempt++) {
      try {
        await this.database.tracePlanLimitRefusal.upsert({
          where: { projectId_day: { projectId, day } },
          create: { projectId, day, refusals: 1 },
          update: { refusals: { increment: 1 } },
        });
        return;
      } catch (error) {
        if (!isUniqueConstraintError(error) || attempt === UPSERT_ATTEMPTS) throw error;
      }
    }
  }

  async countRefusals({
    projectIds,
    fromDayMs,
    toDayMs,
  }: {
    projectIds: readonly string[];
    fromDayMs: number;
    toDayMs: number;
  }): Promise<ReadonlyMap<string, number>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.database.tracePlanLimitRefusal.groupBy({
      by: ["projectId"],
      where: {
        projectId: { in: [...projectIds] },
        day: { gte: dayDate(fromDayMs), lte: dayDate(toDayMs) },
      },
      _sum: { refusals: true },
    });
    return new Map(rows.map((row) => [row.projectId, row._sum.refusals ?? 0]));
  }
}
