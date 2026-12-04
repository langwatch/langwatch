import { prismaTables, skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import { utcDaysOf } from "../../rules/pii-redaction-outcome.rules.ts";
import {
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../pii-redaction-outcome.repository.ts";

type OutcomeDatabase = Pick<PrismaClient, "$executeRaw" | "$queryRaw">;

type OutcomeRow = { day: Date; organizationId: string; outcome: string; batches: number };

/** The daily outcome tally over Postgres: one atomic add per flush, platform-wide reads. */
export class PrismaPiiRedactionOutcomeRepository extends PiiRedactionOutcomeRepository {
  static readonly tables = prismaTables("PiiRedactionDailyOutcome");

  static create({ prisma }: { prisma: OutcomeDatabase }): PrismaPiiRedactionOutcomeRepository {
    return new PrismaPiiRedactionOutcomeRepository(prisma);
  }

  private constructor(private readonly database: OutcomeDatabase) {
    super();
  }

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    if (tallies.length === 0) return;
    const rows = tallies.map(
      (tally) =>
        Prisma.sql`(${new Date(tally.day)}::date, ${tally.organizationId}, ${tally.outcome}, ${tally.batches}, now())`,
    );
    await this.database.$executeRaw`
      INSERT INTO "PiiRedactionDailyOutcome" ("day", "organizationId", "outcome", "batches", "updatedAt")
      VALUES ${Prisma.join(rows)}
      ON CONFLICT ("day", "organizationId", "outcome") DO UPDATE SET
        "batches" = "PiiRedactionDailyOutcome"."batches" + EXCLUDED."batches",
        "updatedAt" = now()`;
  }

  async findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeTally[]> {
    if (range.until <= range.since) return [];
    const days = utcDaysOf(range);
    const rows = await this.database.$queryRaw<OutcomeRow[]>`
      ${skipTenantCheck({
        // Staff read the fallbacks of every organization at once (ADR-202 platform functions).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "day", "organizationId", "outcome", "batches"
      FROM "PiiRedactionDailyOutcome"
      WHERE "day" BETWEEN ${new Date(days.firstDay)}::date AND ${new Date(days.lastDay)}::date
      ORDER BY "day", "organizationId", "outcome"`;
    return rows.map((row) => ({
      day: row.day.getTime(),
      organizationId: row.organizationId,
      outcome: row.outcome,
      batches: Number(row.batches),
    }));
  }
}
