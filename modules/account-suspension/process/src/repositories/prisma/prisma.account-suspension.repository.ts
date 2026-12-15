/**
 * The Postgres backend. Each claim is a raw conditional statement, re-checked under the row
 * lock; the partial unique index keeps one open suspension per person.
 */
import {
  accountSuspensionActorSchema,
  accountSuspensionCountsSchema,
  accountSuspensionStatusSchema,
  accountSuspensionStepSchema,
  sharedOrganizationSchema,
} from "@langwatch/account-suspension-contract";
import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import type { AccountSuspension, PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant, toDate } from "@langwatch/time";
import { z } from "zod";

import type {
  AccountSuspensionRepository,
  AccountSuspensionRow,
  NewAccountSuspension,
} from "../account-suspension.repository.ts";

type SuspensionDatabase = Pick<PrismaClient, "accountSuspension" | "$executeRaw" | "$transaction">;

export class PrismaAccountSuspensionRepository
  extends PrismaRepository.for("AccountSuspension")
  implements AccountSuspensionRepository
{
  static create(database: SuspensionDatabase): PrismaAccountSuspensionRepository {
    return new PrismaAccountSuspensionRepository(database);
  }

  private constructor(private readonly database: SuspensionDatabase) {
    super(database);
  }

  async findOpen({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      where: { userId, liftedAt: null },
    });
    return rows.map(rowOf);
  }

  async findUnlifted({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      where: { userId, status: { not: "lifted" } },
    });
    return rows.map(rowOf);
  }

  async findNewest({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      where: { userId },
      orderBy: [{ suspendedAt: "desc" }, { id: "desc" }],
      take: 1,
    });
    return rows.map(rowOf);
  }

  async findForUser({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      where: { userId },
      orderBy: [{ suspendedAt: "desc" }, { id: "desc" }],
    });
    return rows.map(rowOf);
  }

  async findById({ id }: { id: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({ where: { id } });
    return rows.map(rowOf);
  }

  async findRecent({ limit }: { limit: number }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      orderBy: [{ suspendedAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return rows.map(rowOf);
  }

  async createOpen(
    row: NewAccountSuspension,
    guard?: { newestId: string | null },
  ): Promise<boolean> {
    // One person's writes queue on this lock, so the guard below sees every row written before.
    const lock = this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's lock, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT pg_advisory_xact_lock(hashtextextended(${`account-suspension:${row.userId}`}, 0))`;
    const insert = this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      INSERT INTO "AccountSuspension"
        ("id", "userId", "status", "reason", "actor", "counts", "wasDeactivated",
         "suspendedAt", "lastRunAt", "updatedAt")
      SELECT ${row.id}, ${row.userId}, 'suspending', ${row.reason},
             ${JSON.stringify(row.actor)}::jsonb, ${JSON.stringify(row.counts)}::jsonb,
             ${row.wasDeactivated},
             GREATEST(${toDate(row.suspendedAt)}::timestamp(3),
               (SELECT max(p."suspendedAt") + interval '1 millisecond'
                FROM "AccountSuspension" AS p WHERE p."userId" = ${row.userId})),
             ${toDate(row.suspendedAt)}, now()
      WHERE ${guard === undefined}::boolean
         OR (SELECT n."id" FROM "AccountSuspension" AS n WHERE n."userId" = ${row.userId}
             ORDER BY n."suspendedAt" DESC, n."id" DESC LIMIT 1)
            IS NOT DISTINCT FROM ${guard?.newestId ?? null}::text
      ON CONFLICT ("userId") WHERE "status" <> 'lifted' DO NOTHING`;
    const [, inserted] = await this.database.$transaction([lock, insert]);
    return inserted === 1;
  }

  async recordPrior({
    id,
    disabledOrganizationIds = [],
    stoppedProjectIds = [],
  }: {
    id: string;
    disabledOrganizationIds?: readonly string[];
    stoppedProjectIds?: readonly string[];
  }): Promise<void> {
    await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "disabledOrganizationIds" = ARRAY(
            SELECT DISTINCT unnest("disabledOrganizationIds" || ${[...disabledOrganizationIds]}::text[])),
          "stoppedProjectIds" = ARRAY(
            SELECT DISTINCT unnest("stoppedProjectIds" || ${[...stoppedProjectIds]}::text[])),
          "updatedAt" = now()
      WHERE "id" = ${id}`;
  }

  async finishRun(
    input: Parameters<AccountSuspensionRepository["finishRun"]>[0],
  ): Promise<boolean> {
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "status" = ${input.status},
          "counts" = ${JSON.stringify(input.counts)}::jsonb,
          "failedSteps" = ${[...input.failedSteps]}::text[],
          "needsHuman" = ${JSON.stringify(input.needsHuman)}::jsonb,
          "retries" = ${input.retries},
          "lastRunAt" = ${toDate(input.at)},
          "updatedAt" = now()
      WHERE "id" = ${input.id} AND "liftedAt" IS NULL`;
    return changed === 1;
  }

  async findStuck({
    endedBefore,
    limit,
  }: {
    endedBefore: Instant;
    limit: number;
  }): Promise<AccountSuspensionRow[]> {
    const before = toDate(endedBefore);
    const rows = await this.database.accountSuspension.findMany({
      where: {
        status: "suspending",
        liftedAt: null,
        OR: [{ lastRunAt: { lt: before } }, { lastRunAt: null, suspendedAt: { lt: before } }],
      },
      orderBy: [{ suspendedAt: "asc" }, { id: "asc" }],
      take: limit,
    });
    return rows.map(rowOf);
  }

  async claimRetry({
    id,
    endedBefore,
    at,
  }: {
    id: string;
    endedBefore: Instant;
    at: Instant;
  }): Promise<boolean> {
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "lastRunAt" = ${toDate(at)}, "updatedAt" = now()
      WHERE "id" = ${id} AND "status" = 'suspending' AND "liftedAt" IS NULL
        AND COALESCE("lastRunAt", "suspendedAt") < ${toDate(endedBefore)}`;
    return changed === 1;
  }

  async claimLift(input: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
    attemptId: string;
  }): Promise<boolean> {
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "status" = 'lifting', "liftedAt" = ${toDate(input.at)},
          "liftedByUserId" = ${input.liftedByUserId}, "liftReason" = ${input.liftReason},
          "liftAttemptId" = ${input.attemptId}, "updatedAt" = now()
      WHERE "id" = ${input.id} AND "liftedAt" IS NULL`;
    return changed === 1;
  }

  async beginLiftAttempt({ id, attemptId }: { id: string; attemptId: string }): Promise<boolean> {
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "liftAttemptId" = ${attemptId}, "updatedAt" = now()
      WHERE "id" = ${id} AND "status" = 'lifting'`;
    return changed === 1;
  }

  async finishLift({ id, attemptId }: { id: string; attemptId: string }): Promise<void> {
    await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "status" = 'lifted', "updatedAt" = now()
      WHERE "id" = ${id} AND "status" = 'lifting' AND "liftAttemptId" = ${attemptId}`;
  }

  async reopenLift({ id }: { id: string }): Promise<boolean> {
    try {
      const changed = await this.database.$executeRaw`
        ${skipTenantCheck({
          // One person's suspension, platform-wide (ADR-209).
          SKIP_TENANT_CHECK: true,
        })}
        UPDATE "AccountSuspension" AS s
        SET "status" = 'lifting', "liftAttemptId" = NULL, "updatedAt" = now()
        WHERE s."id" = ${id} AND s."liftedAt" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "AccountSuspension" AS o
            WHERE o."userId" = s."userId" AND o."id" <> s."id" AND o."status" <> 'lifted')`;
      return changed === 1;
    } catch (error) {
      if (isUnliftedConflict(error)) return false;
      throw error;
    }
  }

  async markFoundActive({ id }: { id: string }): Promise<void> {
    await this.database.accountSuspension.updateMany({
      where: { id },
      data: { wasDeactivated: false },
    });
  }
}

/** The insert or reopen another unlifted row for the same person won (the partial unique index). */
function isUnliftedConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "meta" in error &&
    JSON.stringify(error.meta).includes("AccountSuspension_unlifted_userId_key")
  );
}

function rowOf(record: AccountSuspension): AccountSuspensionRow {
  return {
    id: record.id,
    userId: record.userId,
    status: accountSuspensionStatusSchema.parse(record.status),
    reason: record.reason,
    actor: accountSuspensionActorSchema.parse(record.actor),
    failedSteps: z.array(accountSuspensionStepSchema).parse(record.failedSteps ?? []),
    retries: record.retries,
    counts: accountSuspensionCountsSchema.parse(record.counts),
    needsHuman: z.array(sharedOrganizationSchema).parse(record.needsHuman),
    wasDeactivated: record.wasDeactivated,
    disabledOrganizationIds: record.disabledOrganizationIds ?? [],
    stoppedProjectIds: record.stoppedProjectIds ?? [],
    suspendedAt: fromDate(record.suspendedAt),
    lastRunAt: record.lastRunAt && fromDate(record.lastRunAt),
    liftedAt: record.liftedAt && fromDate(record.liftedAt),
    liftedByUserId: record.liftedByUserId,
    liftReason: record.liftReason,
    liftAttemptId: record.liftAttemptId,
  };
}
