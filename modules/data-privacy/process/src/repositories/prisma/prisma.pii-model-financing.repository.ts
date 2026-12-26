import { prismaTables } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import {
  type PiiCheckMarks,
  PiiModelFinancingRepository,
} from "../pii-model-financing.repository.ts";

type CheckMarksRow = { freeMonthlyNanoUsd: bigint | null; maximumNanoUsd: bigint | null };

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

  /** One statement, so of many processes that see the cap passed exactly one writes the day. */
  async claimCapNotice({
    organizationId,
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<boolean> {
    const claimed = await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing" ("organizationId", "capNoticedMonth", "updatedAt")
      VALUES (${organizationId}, ${new Date(noticeDay)}::date, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "capNoticedMonth" = EXCLUDED."capNoticedMonth",
        "updatedAt" = now()
      WHERE "PiiModelFinancing"."capNoticedMonth" IS NULL
        OR "PiiModelFinancing"."capNoticedMonth" < EXCLUDED."capNoticedMonth"`;
    return claimed > 0;
  }

  async releaseCapNotice({
    organizationId,
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "PiiModelFinancing"
      SET "capNoticedMonth" = NULL, "updatedAt" = now()
      WHERE "organizationId" = ${organizationId}
        AND "capNoticedMonth" = ${new Date(noticeDay)}::date`;
  }

  async getCheckMarks({ organizationId }: { organizationId: string }): Promise<PiiCheckMarks> {
    const [row] = await this.database.$queryRaw<CheckMarksRow[]>`
      SELECT "checksFreeMonthlyNanoUsd" AS "freeMonthlyNanoUsd",
        "checksMaximumNanoUsd" AS "maximumNanoUsd"
      FROM "PiiModelFinancing"
      WHERE "organizationId" = ${organizationId}`;
    const { freeMonthlyNanoUsd = null, maximumNanoUsd = null } = row ?? {};
    return {
      freeMonthlyNanoUsd: freeMonthlyNanoUsd === null ? null : Number(freeMonthlyNanoUsd),
      maximumNanoUsd: maximumNanoUsd === null ? null : Number(maximumNanoUsd),
    };
  }

  async setCheckMarks({
    organizationId,
    marks,
  }: {
    organizationId: string;
    marks: PiiCheckMarks;
  }): Promise<void> {
    await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing"
        ("organizationId", "checksFreeMonthlyNanoUsd", "checksMaximumNanoUsd", "updatedAt")
      VALUES (${organizationId}, ${marks.freeMonthlyNanoUsd}, ${marks.maximumNanoUsd}, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "checksFreeMonthlyNanoUsd" = EXCLUDED."checksFreeMonthlyNanoUsd",
        "checksMaximumNanoUsd" = EXCLUDED."checksMaximumNanoUsd",
        "updatedAt" = now()`;
  }

  /** One statement, as the cap notice: of many processes exactly one takes it. */
  async claimChecksNotice({
    organizationId,
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<boolean> {
    const claimed = await this.database.$executeRaw`
      INSERT INTO "PiiModelFinancing" ("organizationId", "checksNoticedMonth", "updatedAt")
      VALUES (${organizationId}, ${new Date(noticeDay)}::date, now())
      ON CONFLICT ("organizationId") DO UPDATE SET
        "checksNoticedMonth" = EXCLUDED."checksNoticedMonth",
        "updatedAt" = now()
      WHERE "PiiModelFinancing"."checksNoticedMonth" IS NULL
        OR "PiiModelFinancing"."checksNoticedMonth" < EXCLUDED."checksNoticedMonth"`;
    return claimed > 0;
  }

  async releaseChecksNotice({
    organizationId,
    noticeDay,
  }: {
    organizationId: string;
    noticeDay: number;
  }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "PiiModelFinancing"
      SET "checksNoticedMonth" = NULL, "updatedAt" = now()
      WHERE "organizationId" = ${organizationId}
        AND "checksNoticedMonth" = ${new Date(noticeDay)}::date`;
  }

  async clearChecksNotice({ organizationId }: { organizationId: string }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "PiiModelFinancing"
      SET "checksNoticedMonth" = NULL, "updatedAt" = now()
      WHERE "organizationId" = ${organizationId}`;
  }
}
