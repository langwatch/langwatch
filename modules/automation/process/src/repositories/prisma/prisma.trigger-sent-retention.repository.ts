import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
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
   * The prune condition on `"TriggerSent" AS "expired"`, shared with the census count so the
   * count cannot drift from the delete. Callers alias the table as `"expired"`.
   */
  static prunableCondition({ cutoff }: { cutoff: Date }): Prisma.Sql {
    return Prisma.sql`
    "expired"."createdAt" < ${cutoff}
    AND "expired"."openIncidentKey" IS NULL
    AND (
      ("expired"."customGraphId" IS NULL AND "expired"."resolvedAt" IS NULL)
      OR (
        "expired"."resolvedAt" < ${cutoff}
        AND EXISTS (
          SELECT 1 FROM "TriggerSent" AS "newer"
          WHERE "newer"."triggerId" = "expired"."triggerId"
            AND "newer"."customGraphId" IS NOT DISTINCT FROM "expired"."customGraphId"
            AND COALESCE("newer"."groupKey", '') = COALESCE("expired"."groupKey", '')
            AND "newer"."resolvedAt" IS NOT NULL
            AND "newer"."openIncidentKey" IS NULL
            AND ("newer"."createdAt", "newer"."id") > ("expired"."createdAt", "expired"."id")
        )
      )
    )
  `;
  }

  /**
   * A trace or report fire goes by its fire time; an incident, graph or value, once resolved before
   * the cutoff, never while it is the newest resolved row of its trigger, graph and group (the next
   * digest chains from it). A row holding an open-incident claim is never touched.
   */
  async deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const cutoff = toDate(before);
    return this.database.$executeRaw`
      DELETE FROM "TriggerSent"
      WHERE "id" IN (
        SELECT "id" FROM "TriggerSent" AS "expired"
        WHERE ${PrismaTriggerSentRetentionRepository.prunableCondition({ cutoff })}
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
