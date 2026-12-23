import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";

import type { AuthzAuditRow } from "../authz-audit-trail.repository.ts";
import { AuthzLookRecordRepository } from "../authz-look-record.repository.ts";
import { PrismaAuthzAuditRepository } from "./prisma.authz-audit.repository.ts";

/** A person waits on this: longer than Prisma's 2s and 5s for a busy pool, but still bounded. */
const LOOK_RECORD_MAX_WAIT_MS = 5_000;
const LOOK_RECORD_TIMEOUT_MS = 10_000;

/** The lock, the check and the insert share one transaction, and so one connection. */
export class PrismaAuthzLookRecordRepository extends AuthzLookRecordRepository {
  static create(options: {
    prisma: Pick<PrismaClient, "$transaction">;
  }): PrismaAuthzLookRecordRepository {
    return new PrismaAuthzLookRecordRepository(options.prisma);
  }

  private constructor(private readonly prisma: Pick<PrismaClient, "$transaction">) {
    super();
  }

  async insertOnce({
    key,
    row,
    ids,
    since,
  }: {
    key: string;
    row: AuthzAuditRow;
    ids: readonly string[];
    since: Instant;
  }): Promise<Instant> {
    return this.prisma.$transaction(
      async (transaction) => {
        await transaction.$executeRaw` ${skipTenantCheck({
          // Advisory-lock helper, the key names one person's look.
          SKIP_TENANT_CHECK: true,
        })}
SELECT pg_advisory_xact_lock(hashtextextended(${`authz-look:${key}`}, 0))`;
        const standing = await transaction.auditLog.findFirst({
          where: {
            organizationId: row.organizationId,
            id: { in: [...ids] },
            createdAt: { gt: toDate(since) },
          },
          select: { createdAt: true },
          orderBy: { createdAt: "desc" },
        });
        if (standing) return fromDate(standing.createdAt);
        await PrismaAuthzAuditRepository.create(transaction).insert(row);
        return row.createdAt;
      },
      { maxWait: LOOK_RECORD_MAX_WAIT_MS, timeout: LOOK_RECORD_TIMEOUT_MS },
    );
  }
}
