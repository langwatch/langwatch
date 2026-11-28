import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { toDate, type Instant } from "@langwatch/time";

import { TriggerSentRetentionRepository } from "../trigger-sent-retention.repository.ts";

type TriggerSentRetentionDatabase = Pick<PrismaClient, "$executeRaw">;

export class PrismaTriggerSentRetentionRepository extends TriggerSentRetentionRepository {
  private constructor(private readonly database: TriggerSentRetentionDatabase) {
    super();
  }

  static create(database: TriggerSentRetentionDatabase): PrismaTriggerSentRetentionRepository {
    return new PrismaTriggerSentRetentionRepository(database);
  }

  /**
   * A trace row goes by its fire time; a graph row only once resolved before the cutoff, and never
   * the latest one of its trigger and graph: the next incident's fire digest chains from it.
   */
  async deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const cutoff = toDate(before);
    return this.database.$executeRaw`
      DELETE FROM "TriggerSent"
      WHERE "id" IN (
        SELECT "id" FROM "TriggerSent" AS "expired"
        WHERE "expired"."createdAt" < ${cutoff}
          AND (
            "expired"."traceId" IS NOT NULL
            OR (
              "expired"."resolvedAt" < ${cutoff}
              AND EXISTS (
                SELECT 1 FROM "TriggerSent" AS "newer"
                WHERE "newer"."triggerId" = "expired"."triggerId"
                  AND "newer"."customGraphId" IS NOT DISTINCT FROM "expired"."customGraphId"
                  AND "newer"."traceId" IS NULL
                  AND ("newer"."createdAt", "newer"."id") > ("expired"."createdAt", "expired"."id")
              )
            )
          )
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      ${skipTenantCheck({
        // TriggerSent retention prune: system-owned maintenance across every project
        SKIP_TENANT_CHECK: true,
      })}
    `;
  }
}