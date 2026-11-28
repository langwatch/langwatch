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

  /** A trace row goes by its fire time; a graph row only once resolved before the cutoff. */
  async deleteExpiredBatch({ before, limit }: { before: Instant; limit: number }): Promise<number> {
    const cutoff = toDate(before);
    return this.database.$executeRaw`
      DELETE FROM "TriggerSent"
      WHERE "id" IN (
        SELECT "id" FROM "TriggerSent"
        WHERE "createdAt" < ${cutoff}
          AND ("traceId" IS NOT NULL OR "resolvedAt" < ${cutoff})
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
