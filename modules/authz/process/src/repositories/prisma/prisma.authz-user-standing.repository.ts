import {
  authzStandingSchema,
  type AuthzStanding,
  type AuthzStandingInput,
} from "@langwatch/authz-contract";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { toDate, type Instant } from "@langwatch/time";
import { z } from "zod";

import { AuthzUserStandingRepository } from "../authz-user-standing.repository.ts";

/** The raw statements the standing table is written in: each upsert is one statement. */
type PrismaAuthzUserStandingDatabase = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
};

const userIdRowsSchema = z.array(z.object({ userId: z.string() }));
const standingRowsSchema = z.array(authzStandingSchema);

export class PrismaAuthzUserStandingRepository extends AuthzUserStandingRepository {
  static create(options: {
    database: PrismaAuthzUserStandingDatabase;
  }): PrismaAuthzUserStandingRepository {
    return new PrismaAuthzUserStandingRepository(options.database);
  }

  private constructor(private readonly database: PrismaAuthzUserStandingDatabase) {
    super();
  }

  async recordDeactivated({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    await this.recordActivation({ userId, at, deactivated: true });
  }

  async recordReactivated({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    await this.recordActivation({ userId, at, deactivated: false });
  }

  async recordErased({ userId, at }: { userId: string; at: Instant }): Promise<void> {
    const when = toDate(at);
    await this.database.$executeRaw`
      ${skipTenantCheck({
        // Platform-wide; a user's standing belongs to no organization.
        SKIP_TENANT_CHECK: true,
      })}
      INSERT INTO "AuthzUserStanding" ("userId", "erasedAt", "standingChangedAt")
      VALUES (${userId}, ${when}, ${when})
      ON CONFLICT ("userId") DO UPDATE
      SET "erasedAt" = COALESCE("AuthzUserStanding"."erasedAt", EXCLUDED."erasedAt")
    `;
  }

  async findInactiveUserIds({ userIds }: { userIds: readonly string[] }): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.database.$queryRaw`
      ${skipTenantCheck({
        // Platform-wide; a user's standing belongs to no organization.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "userId" FROM "AuthzUserStanding"
      WHERE "userId" = ANY(${[...new Set(userIds)]})
        AND ("deactivatedAt" IS NOT NULL OR "erasedAt" IS NOT NULL)
    `;

    return userIdRowsSchema.parse(rows).map((row) => row.userId);
  }

  /**
   * One statement over authz's standing table and the memberships it reads for every decision.
   * A missing membership row leaves the person in standing; an organisation with no members stands.
   */
  async getStanding({ organizationId, userId }: AuthzStandingInput): Promise<AuthzStanding> {
    const rows = await this.database.$queryRaw`
      ${skipTenantCheck({
        // One organisation's memberships and the platform-wide standing table (ADR-210).
        SKIP_TENANT_CHECK: true,
      })}
      SELECT
        NOT EXISTS (
          SELECT 1 FROM "AuthzUserStanding" s
           WHERE s."userId" = ${userId}
             AND (s."deactivatedAt" IS NOT NULL OR s."erasedAt" IS NOT NULL)
        ) AND NOT EXISTS (
          SELECT 1 FROM "OrganizationUser" m
           WHERE m."organizationId" = ${organizationId}
             AND m."userId" = ${userId}
             AND m."disabledAt" IS NOT NULL
        ) AS "person",
        NOT EXISTS (
          SELECT 1 FROM "OrganizationUser" m WHERE m."organizationId" = ${organizationId}
        ) OR EXISTS (
          SELECT 1 FROM "OrganizationUser" m
          LEFT JOIN "AuthzUserStanding" s ON s."userId" = m."userId"
           WHERE m."organizationId" = ${organizationId}
             AND m."disabledAt" IS NULL
             AND s."deactivatedAt" IS NULL
             AND s."erasedAt" IS NULL
        ) AS "organization"
    `;
    const [standing] = standingRowsSchema.parse(rows);
    if (!standing) throw new Error("The standing statement answered no row");

    return standing;
  }

  /**
   * Applies only a fact newer than the last one applied, so a redelivery or a late one is a no-op.
   * Facts are ordered by each pod's clock (no log position reaches a peer subscriber), so a tie
   * goes to the deactivation: when the order is unknowable, access ends rather than continues.
   */
  private async recordActivation({
    userId,
    at,
    deactivated,
  }: {
    userId: string;
    at: Instant;
    deactivated: boolean;
  }): Promise<void> {
    const when = toDate(at);
    await this.database.$executeRaw`
      ${skipTenantCheck({
        // Platform-wide; a user's standing belongs to no organization.
        SKIP_TENANT_CHECK: true,
      })}
      INSERT INTO "AuthzUserStanding" ("userId", "deactivatedAt", "standingChangedAt")
      VALUES (${userId}, ${deactivated ? when : null}, ${when})
      ON CONFLICT ("userId") DO UPDATE
      SET "deactivatedAt" = EXCLUDED."deactivatedAt",
          "standingChangedAt" = EXCLUDED."standingChangedAt"
      WHERE "AuthzUserStanding"."standingChangedAt" < EXCLUDED."standingChangedAt"
         OR (EXCLUDED."deactivatedAt" IS NOT NULL
             AND "AuthzUserStanding"."standingChangedAt" = EXCLUDED."standingChangedAt")
    `;
  }
}
