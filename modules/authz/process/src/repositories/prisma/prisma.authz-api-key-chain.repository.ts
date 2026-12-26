import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import {
  type ApiKeyChainRow,
  MAX_API_KEY_ANCESTORS,
} from "../eventing/eventing.authz-read.mapper.ts";

export type AuthzApiKeyChainDatabase = Pick<PrismaClient, "$queryRaw">;

/** The one read of `ApiKey` a decision needs raw SQL for; api-key owns the table. */
export class PrismaAuthzApiKeyChainRepository {
  static create(database: AuthzApiKeyChainDatabase): PrismaAuthzApiKeyChainRepository {
    return new PrismaAuthzApiKeyChainRepository(database);
  }

  private constructor(private readonly database: AuthzApiKeyChainDatabase) {}

  /** A key and the keys it came from, in one statement: every request by key asks. The depth is
   *  what ends a cycle, so a key can come back more than once. */
  findChain({ apiKeyId }: { apiKeyId: string }): Promise<ApiKeyChainRow[]> {
    return this.database.$queryRaw<ApiKeyChainRow[]>`
      ${skipTenantCheck({
        // Keyed by an authenticated key's own id, and by the ids those rows name.
        SKIP_TENANT_CHECK: true,
      })}
      WITH RECURSIVE chain AS (
        SELECT "id", "userId", "createdByUserId", "lineageApiKeyId", "isSystemManaged",
               0 AS "depth"
          FROM "ApiKey"
         WHERE "id" = ${apiKeyId}
        UNION ALL
        SELECT k."id", k."userId", k."createdByUserId", k."lineageApiKeyId", k."isSystemManaged",
               chain."depth" + 1
          FROM chain
          JOIN "ApiKey" k ON k."id" = chain."lineageApiKeyId"
         WHERE chain."depth" < ${MAX_API_KEY_ANCESTORS}::int
      )
      SELECT "id", "userId", "createdByUserId", "lineageApiKeyId", "isSystemManaged" FROM chain
    `;
  }
}
