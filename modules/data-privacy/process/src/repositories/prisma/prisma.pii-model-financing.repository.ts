import { prismaTables } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import { PiiModelFinancingRepository } from "../pii-model-financing.repository.ts";

type FinancingDatabase = Pick<PrismaClient, "$executeRaw" | "$queryRaw">;

/** The financing records over Postgres, one row per organization once something happened. */
export class PrismaPiiModelFinancingRepository extends PiiModelFinancingRepository {
  static readonly tables = prismaTables("PiiModelFinancing");

  static create({ prisma }: { prisma: FinancingDatabase }): PrismaPiiModelFinancingRepository {
    return new PrismaPiiModelFinancingRepository(prisma);
  }

  private constructor(private readonly database: FinancingDatabase) {
    super();
  }

  async getTerms({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Readonly<{ ended: boolean; keptFree: boolean }>> {
    const rows = await this.database.$queryRaw<{ ended: boolean; keptFree: boolean }[]>`
      SELECT "endedAt" IS NOT NULL AS "ended", "keptFree"
      FROM "PiiModelFinancing"
      WHERE "organizationId" = ${organizationId}`;
    return rows[0] ?? { ended: false, keptFree: false };
  }

  async setKeptFree({
    organizationId,
    keptFree,
  }: {
    organizationId: string;
    keptFree: boolean;
  }): Promise<void> {
    await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing" ("organizationId", "keptFree", "updatedAt")
      VALUES (${organizationId}, ${keptFree}, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "keptFree" = EXCLUDED."keptFree",
        "updatedAt" = now()`;
  }

  async recordEnded({
    organizationId,
    userId,
    endedAt,
  }: {
    organizationId: string;
    userId: string;
    endedAt: number;
  }): Promise<void> {
    await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing" ("organizationId", "endedAt", "endedByUserId", "updatedAt")
      VALUES (${organizationId}, ${new Date(endedAt)}, ${userId}, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "endedAt" = EXCLUDED."endedAt",
        "endedByUserId" = EXCLUDED."endedByUserId",
        "updatedAt" = now()
      WHERE "PiiModelFinancing"."endedAt" IS NULL`;
  }

  /** One statement, so of many processes that see the cap passed exactly one writes the month. */
  async claimCapNotice({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: number;
  }): Promise<boolean> {
    const claimed = await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing" ("organizationId", "capNoticedMonth", "updatedAt")
      VALUES (${organizationId}, ${new Date(monthStart)}::date, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "capNoticedMonth" = EXCLUDED."capNoticedMonth",
        "updatedAt" = now()
      WHERE "PiiModelFinancing"."capNoticedMonth" IS NULL
        OR "PiiModelFinancing"."capNoticedMonth" < EXCLUDED."capNoticedMonth"`;
    return claimed > 0;
  }

  async releaseCapNotice({
    organizationId,
    monthStart,
  }: {
    organizationId: string;
    monthStart: number;
  }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "PiiModelFinancing"
      SET "capNoticedMonth" = NULL, "updatedAt" = now()
      WHERE "organizationId" = ${organizationId}
        AND "capNoticedMonth" = ${new Date(monthStart)}::date`;
  }
}
