import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";
import { prismaTables, skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";

import type { PiiModelDay } from "../../rules/pii-model-financing.rules.ts";
import { utcDaysOf, utcDayStartOf } from "../../rules/pii-redaction-outcome.rules.ts";
import {
  type PiiCheckCharacters,
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../pii-redaction-outcome.repository.ts";

type OutcomeDatabase = Pick<PrismaClient, "$executeRaw" | "$queryRaw" | "$transaction">;

type OutcomeRow = { day: Date; organizationId: string; outcome: string; batches: number };

type UsageRow = {
  day: Date;
  organizationId: string;
  use: string;
  outcome: string;
  batches: number;
  texts: bigint;
  characters: bigint;
  calls: bigint;
  heldTexts: bigint;
  heldCalls: bigint;
  oversizedBatches: number;
};

type ModelDayRow = {
  day: Date;
  characters: bigint;
  freeCharacters: bigint;
  freeCostNanoUsd: bigint;
};

type CheckCharactersRow = Record<keyof PiiCheckCharacters, bigint>;

/** The daily outcome and usage tallies over Postgres: one atomic add per flush, platform reads. */
export class PrismaPiiRedactionOutcomeRepository extends PiiRedactionOutcomeRepository {
  static readonly tables = prismaTables("PiiRedactionDailyOutcome", "PiiRedactionDailyUsage");

  static create({ prisma }: { prisma: OutcomeDatabase }): PrismaPiiRedactionOutcomeRepository {
    return new PrismaPiiRedactionOutcomeRepository(prisma);
  }

  private constructor(private readonly database: OutcomeDatabase) {
    super();
  }

  /** Both tables in one transaction, so a flush retried after a failed write never counts twice. */
  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    if (tallies.length === 0) return;
    const usageRows = tallies.map(
      (t) =>
        Prisma.sql`(${new Date(t.day)}::date, ${t.organizationId}, ${t.use}, ${t.outcome}, ${t.batches}, ${t.texts}, ${t.characters}, ${t.calls}, ${t.heldTexts}, ${t.heldCalls}, ${t.oversizedBatches}, ${t.freeCharacters}, ${t.freeCostNanoUsd}, now())`,
    );
    const writes = [
      this.database.$executeRaw`
        INSERT INTO "PiiRedactionDailyUsage" ("day", "organizationId", "use", "outcome", "batches", "texts", "characters", "calls", "heldTexts", "heldCalls", "oversizedBatches", "freeCharacters", "freeCostNanoUsd", "updatedAt")
        VALUES ${Prisma.join(usageRows)}
        ON CONFLICT ("day", "organizationId", "use", "outcome") DO UPDATE SET
          "batches" = "PiiRedactionDailyUsage"."batches" + EXCLUDED."batches",
          "texts" = "PiiRedactionDailyUsage"."texts" + EXCLUDED."texts",
          "characters" = "PiiRedactionDailyUsage"."characters" + EXCLUDED."characters",
          "calls" = "PiiRedactionDailyUsage"."calls" + EXCLUDED."calls",
          "heldTexts" = "PiiRedactionDailyUsage"."heldTexts" + EXCLUDED."heldTexts",
          "heldCalls" = "PiiRedactionDailyUsage"."heldCalls" + EXCLUDED."heldCalls",
          "oversizedBatches" =
            "PiiRedactionDailyUsage"."oversizedBatches" + EXCLUDED."oversizedBatches",
          "freeCharacters" =
            "PiiRedactionDailyUsage"."freeCharacters" + EXCLUDED."freeCharacters",
          "freeCostNanoUsd" =
            "PiiRedactionDailyUsage"."freeCostNanoUsd" + EXCLUDED."freeCostNanoUsd",
          "updatedAt" = now()`,
    ];
    // The tally keys on use too, so trace masking rows are already one per day, org and outcome.
    const masking = tallies.filter((t) => t.use === "trace_masking" && t.batches > 0);
    if (masking.length > 0) {
      const outcomeRows = masking.map(
        (t) =>
          Prisma.sql`(${new Date(t.day)}::date, ${t.organizationId}, ${t.outcome}, ${t.batches}, now())`,
      );
      writes.push(this.database.$executeRaw`
        INSERT INTO "PiiRedactionDailyOutcome" ("day", "organizationId", "outcome", "batches", "updatedAt")
        VALUES ${Prisma.join(outcomeRows)}
        ON CONFLICT ("day", "organizationId", "outcome") DO UPDATE SET
          "batches" = "PiiRedactionDailyOutcome"."batches" + EXCLUDED."batches",
          "updatedAt" = now()`);
    }
    await this.database.$transaction(writes);
  }

  async findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeCount[]> {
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

  async findUsage(range: { since: number; until: number }): Promise<PiiRedactionUsageCount[]> {
    if (range.until <= range.since) return [];
    const days = utcDaysOf(range);
    const rows = await this.database.$queryRaw<UsageRow[]>`
      ${skipTenantCheck({
        // Staff read the usage of every organization at once (ADR-202 platform functions).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "day", "organizationId", "use", "outcome", "batches", "texts", "characters", "calls",
        "heldTexts", "heldCalls", "oversizedBatches"
      FROM "PiiRedactionDailyUsage"
      WHERE "day" BETWEEN ${new Date(days.firstDay)}::date AND ${new Date(days.lastDay)}::date
        AND "batches" > 0
      ORDER BY "day", "organizationId", "use", "outcome"`;
    return rows.map((row) => ({
      day: row.day.getTime(),
      organizationId: row.organizationId,
      use: row.use,
      outcome: row.outcome,
      batches: Number(row.batches),
      texts: Number(row.texts),
      characters: Number(row.characters),
      calls: Number(row.calls),
      heldTexts: Number(row.heldTexts),
      heldCalls: Number(row.heldCalls),
      oversizedBatches: Number(row.oversizedBatches),
    }));
  }

  async findModelDays({
    organizationId,
    ...range
  }: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiModelDay[]> {
    if (range.until <= range.since) return [];
    const days = utcDaysOf(range);
    const rows = await this.database.$queryRaw<ModelDayRow[]>`
      SELECT "day",
        COALESCE(SUM("characters") FILTER (WHERE "use" = 'trace_masking'), 0)::bigint
          AS "characters",
        COALESCE(
          SUM(CASE WHEN "outcome" = 'ok' THEN "freeCharacters" ELSE "characters" END)
            FILTER (WHERE "use" = 'trace_masking'),
          0)::bigint AS "freeCharacters",
        COALESCE(SUM("freeCostNanoUsd") FILTER (WHERE "outcome" = 'ok'), 0)::bigint
          AS "freeCostNanoUsd"
      FROM "PiiRedactionDailyUsage"
      WHERE "organizationId" = ${organizationId}
        AND "outcome" IN ('ok', 'financing_capped')
        AND "day" BETWEEN ${new Date(days.firstDay)}::date AND ${new Date(days.lastDay)}::date
      GROUP BY "day"
      ORDER BY "day"`;
    return rows.map((row) => ({
      day: row.day.getTime(),
      characters: Number(row.characters),
      freeCharacters: Number(row.freeCharacters),
      freeCostNanoUsd: Number(row.freeCostNanoUsd),
    }));
  }

  async sumCheckCharacters({
    organizationId,
    ...range
  }: {
    organizationId: string;
    since: number;
    until: number;
  }): Promise<PiiCheckCharacters> {
    if (range.until <= range.since) {
      return { characters: 0, evaluatorCharacters: 0, guardrailCharacters: 0 };
    }
    const days = utcDaysOf(range);
    const [row] = await this.database.$queryRaw<CheckCharactersRow[]>`
      SELECT COALESCE(SUM("characters"), 0)::bigint AS "characters",
        COALESCE(SUM("characters") FILTER (WHERE "use" = 'evaluator'), 0)::bigint
          AS "evaluatorCharacters",
        COALESCE(SUM("characters") FILTER (WHERE "use" = 'guardrail'), 0)::bigint
          AS "guardrailCharacters"
      FROM "PiiRedactionDailyUsage"
      WHERE "organizationId" = ${organizationId}
        AND "use" <> 'trace_masking'
        AND "outcome" IN ('ok', 'held')
        AND "day" BETWEEN ${new Date(days.firstDay)}::date AND ${new Date(days.lastDay)}::date`;
    return {
      characters: Number(row?.characters ?? 0),
      evaluatorCharacters: Number(row?.evaluatorCharacters ?? 0),
      guardrailCharacters: Number(row?.guardrailCharacters ?? 0),
    };
  }

  async hasCheckUse({
    organizationId,
    until,
  }: {
    organizationId: string;
    until: number;
  }): Promise<boolean> {
    const [row] = await this.database.$queryRaw<{ used: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM "PiiRedactionDailyUsage"
        WHERE "organizationId" = ${organizationId}
          AND "use" IN ('evaluator', 'guardrail')
          AND ("batches" > 0 OR "characters" > 0)
          AND "day" < ${new Date(utcDayStartOf(until))}::date
      ) AS "used"`;
    return row?.used === true;
  }
}
