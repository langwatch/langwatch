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

type SuspensionDatabase = Pick<PrismaClient, "accountSuspension" | "$executeRaw">;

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

  async findNewest({ userId }: { userId: string }): Promise<AccountSuspensionRow[]> {
    const rows = await this.database.accountSuspension.findMany({
      where: { userId },
      orderBy: [{ suspendedAt: "desc" }, { id: "desc" }],
      take: 1,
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

  async createOpen(row: NewAccountSuspension): Promise<boolean> {
    const inserted = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      INSERT INTO "AccountSuspension"
        ("id", "userId", "status", "reason", "actor", "counts", "wasDeactivated",
         "suspendedAt", "updatedAt")
      VALUES (${row.id}, ${row.userId}, 'suspending', ${row.reason},
              ${JSON.stringify(row.actor)}::jsonb, ${JSON.stringify(row.counts)}::jsonb,
              ${row.wasDeactivated}, ${toDate(row.suspendedAt)}, now())
      ON CONFLICT ("userId") WHERE "liftedAt" IS NULL DO NOTHING`;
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
    const status = input.failedSteps.length === 0 ? "active" : "suspending";
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "status" = ${status},
          "counts" = ${JSON.stringify(input.counts)}::jsonb,
          "failedSteps" = ${[...input.failedSteps]}::text[],
          "needsHuman" = ${JSON.stringify(input.needsHuman)}::jsonb,
          "updatedAt" = now()
      WHERE "id" = ${input.id} AND "liftedAt" IS NULL`;
    return changed === 1;
  }

  async claimLift(input: {
    id: string;
    liftedByUserId: string;
    liftReason: string;
    at: Instant;
  }): Promise<boolean> {
    const changed = await this.database.$executeRaw`
      ${skipTenantCheck({
        // One person's suspension, platform-wide (ADR-209).
        SKIP_TENANT_CHECK: true,
      })}
      UPDATE "AccountSuspension"
      SET "status" = 'lifted', "liftedAt" = ${toDate(input.at)},
          "liftedByUserId" = ${input.liftedByUserId}, "liftReason" = ${input.liftReason},
          "updatedAt" = now()
      WHERE "id" = ${input.id} AND "liftedAt" IS NULL`;
    return changed === 1;
  }
}

function rowOf(record: AccountSuspension): AccountSuspensionRow {
  return {
    id: record.id,
    userId: record.userId,
    status: accountSuspensionStatusSchema.parse(record.status),
    reason: record.reason,
    actor: accountSuspensionActorSchema.parse(record.actor),
    failedSteps: z.array(accountSuspensionStepSchema).parse(record.failedSteps ?? []),
    counts: accountSuspensionCountsSchema.parse(record.counts),
    needsHuman: z.array(sharedOrganizationSchema).parse(record.needsHuman),
    wasDeactivated: record.wasDeactivated,
    disabledOrganizationIds: record.disabledOrganizationIds ?? [],
    stoppedProjectIds: record.stoppedProjectIds ?? [],
    suspendedAt: fromDate(record.suspendedAt),
    liftedAt: record.liftedAt && fromDate(record.liftedAt),
    liftedByUserId: record.liftedByUserId,
    liftReason: record.liftReason,
  };
}
