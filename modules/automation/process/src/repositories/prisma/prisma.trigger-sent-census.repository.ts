import type { AutomationEvaluationAlertFire } from "@langwatch/automation-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, toDate, type Instant } from "@langwatch/time";

import {
  TriggerSentCensusRepository,
  type TriggerSentFiredTrigger,
  type TriggerSentRetentionCount,
} from "../trigger-sent-census.repository.ts";

type TriggerSentCensusDatabase = Pick<PrismaClient, "$queryRaw">;

type RetentionRow = {
  rows: bigint;
  expiredRows: bigint;
  prunableRows: bigint;
  oldestCreatedAt: Date | null;
};

type FiredTriggerRow = {
  projectId: string;
  triggerId: string;
  filters: unknown;
  filterQuery: string | null;
};

type FireRow = { projectId: string; triggerId: string; traceId: string; createdAt: Date };

export class PrismaTriggerSentCensusRepository extends TriggerSentCensusRepository {
  private constructor(private readonly database: TriggerSentCensusDatabase) {
    super();
  }

  static create(database: TriggerSentCensusDatabase): PrismaTriggerSentCensusRepository {
    return new PrismaTriggerSentCensusRepository(database);
  }

  /** `prunableRows` repeats the prune's own WHERE (prisma.trigger-sent-retention.repository.ts). */
  async countRetention({ before }: { before: Instant }): Promise<TriggerSentRetentionCount> {
    const cutoff = toDate(before);
    const [row] = await this.database.$queryRaw<RetentionRow[]>`
      ${skipTenantCheck({
        // Staff count the sent-alert rows of every project at once (ADR-202 platform functions).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT
        count(*) AS "rows",
        count(*) FILTER (WHERE "expired"."createdAt" < ${cutoff}) AS "expiredRows",
        count(*) FILTER (
          WHERE "expired"."createdAt" < ${cutoff}
            AND "expired"."openIncidentKey" IS NULL
            AND (
              "expired"."customGraphId" IS NULL
              OR (
                "expired"."resolvedAt" < ${cutoff}
                AND EXISTS (
                  SELECT 1 FROM "TriggerSent" AS "newer"
                  WHERE "newer"."triggerId" = "expired"."triggerId"
                    AND "newer"."customGraphId" = "expired"."customGraphId"
                    AND "newer"."resolvedAt" IS NOT NULL
                    AND "newer"."openIncidentKey" IS NULL
                    AND ("newer"."createdAt", "newer"."id") > ("expired"."createdAt", "expired"."id")
                )
              )
            )
        ) AS "prunableRows",
        min("expired"."createdAt") AS "oldestCreatedAt"
      FROM "TriggerSent" AS "expired"
    `;
    return {
      rows: Number(row?.rows ?? 0),
      expiredRows: Number(row?.expiredRows ?? 0),
      prunableRows: Number(row?.prunableRows ?? 0),
      oldestCreatedAt: row?.oldestCreatedAt
        ? Temporal.Instant.fromEpochMilliseconds(row.oldestCreatedAt.getTime())
        : null,
    };
  }

  async findTraceFiredTriggers({
    since,
    until,
  }: {
    since: Instant;
    until: Instant;
  }): Promise<TriggerSentFiredTrigger[]> {
    if (Temporal.Instant.compare(until, since) <= 0) return [];
    const rows = await this.database.$queryRaw<FiredTriggerRow[]>`
      ${skipTenantCheck({
        // Staff read which triggers of every project sent trace alerts (ADR-202 platform).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "t"."projectId", "t"."id" AS "triggerId", "t"."filters", "t"."filterQuery"
      FROM "Trigger" AS "t"
      WHERE "t"."id" IN (
        SELECT DISTINCT "s"."triggerId" FROM "TriggerSent" AS "s"
        WHERE "s"."createdAt" >= ${toDate(since)}
          AND "s"."createdAt" < ${toDate(until)}
          AND "s"."traceId" IS NOT NULL
      )
      ORDER BY "t"."projectId", "t"."id"
    `;
    return rows.map((row) => ({
      projectId: row.projectId,
      triggerId: row.triggerId,
      filters: filtersOf(row.filters),
      filterQuery: row.filterQuery,
    }));
  }

  async findTraceFires({
    triggerIds,
    since,
    until,
    limit,
  }: {
    triggerIds: readonly string[];
    since: Instant;
    until: Instant;
    limit: number;
  }): Promise<AutomationEvaluationAlertFire[]> {
    if (triggerIds.length === 0 || Temporal.Instant.compare(until, since) <= 0) return [];
    const rows = await this.database.$queryRaw<FireRow[]>`
      ${skipTenantCheck({
        // Staff read the trace alerts of named triggers across projects (ADR-202 platform).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "projectId", "triggerId", "traceId", "createdAt"
      FROM "TriggerSent"
      WHERE "triggerId" IN (${Prisma.join([...triggerIds])})
        AND "createdAt" >= ${toDate(since)}
        AND "createdAt" < ${toDate(until)}
        AND "traceId" IS NOT NULL
      ORDER BY "createdAt" DESC, "id" DESC
      LIMIT ${limit}
    `;
    return rows.map((row) => ({
      projectId: row.projectId,
      triggerId: row.triggerId,
      traceId: row.traceId,
      firedAt: row.createdAt.getTime(),
    }));
  }
}

/** A stored filter object, or one an earlier release stored as JSON text; else no filters. */
function filtersOf(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? parsedJson(value) : value;
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
