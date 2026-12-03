/**
 * @vitest-environment node
 * The one standing statement credentials are held to (ADR-210), on real Postgres: authz's own
 * standing table and the memberships it already reads.
 * Spec: modules/authz/specs/credential-standing.feature
 */
import { randomUUID } from "node:crypto";

import { PrismaDriverAdapterService, skipTenantCheck } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaAuthzUserStandingRepository } from "../prisma.authz-user-standing.repository.ts";

const DB_URL = process.env.DATABASE_URL ?? process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("given credential standing over a real database", () => {
  const prisma = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(DB_URL ?? "").adapter,
  });
  const standings = PrismaAuthzUserStandingRepository.create({ database: prisma });
  const ns = randomUUID().slice(0, 8);
  const shared = `org-shared-${ns}`;
  const alone = `org-alone-${ns}`;
  const empty = `org-empty-${ns}`;
  const alice = `alice-${ns}`;
  const bob = `bob-${ns}`;
  const carol = `carol-${ns}`;
  const people = [alice, bob, carol];
  const organizations = [shared, alone, empty];

  beforeAll(async () => {
    for (const id of people) {
      await prisma.user.create({ data: { id, email: `${id}@example.test`, name: id } });
    }
    for (const id of organizations) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    await prisma.organizationUser.createMany({
      data: [
        { organizationId: shared, userId: alice, role: "ADMIN" },
        { organizationId: shared, userId: bob, role: "MEMBER", disabledAt: new Date() },
        { organizationId: shared, userId: carol, role: "MEMBER" },
        { organizationId: alone, userId: alice, role: "ADMIN" },
      ],
    });
    await standings.recordDeactivated({
      userId: alice,
      at: Temporal.Instant.fromEpochMilliseconds(Date.now()),
    });
  });

  afterAll(async () => {
    await prisma.$executeRaw`
      ${skipTenantCheck({
        // Removes this suite's memberships, which span the three organisations it made.
        SKIP_TENANT_CHECK: true,
      })}
      DELETE FROM "OrganizationUser" WHERE "organizationId" = ANY(${organizations})
    `;
    await prisma.$executeRaw`
      ${skipTenantCheck({
        // Removes this suite's standing rows; the standing table belongs to no organisation.
        SKIP_TENANT_CHECK: true,
      })}
      DELETE FROM "AuthzUserStanding" WHERE "userId" = ANY(${people})
    `;
    await prisma.organization.deleteMany({ where: { id: { in: organizations } } });
    await prisma.user.deleteMany({ where: { id: { in: people } } });
    await prisma.$disconnect();
  });

  /** @scenario A deactivated, erased or disabled person is out of standing */
  it("holds a deactivated person and a disabled member out of standing", async () => {
    await expect(standings.getStanding({ organizationId: shared, userId: alice })).resolves.toEqual(
      { person: false, organization: true },
    );
    await expect(standings.getStanding({ organizationId: shared, userId: bob })).resolves.toEqual({
      person: false,
      organization: true,
    });
    await expect(standings.getStanding({ organizationId: shared, userId: carol })).resolves.toEqual(
      { person: true, organization: true },
    );
  });

  /** @scenario An organisation where nobody stands is suspended */
  it("answers an organisation whose only member is retired as suspended", async () => {
    const standing = await standings.getStanding({ organizationId: alone, userId: null });

    expect(standing).toEqual({ person: true, organization: false });
  });

  /** @scenario An organisation with no members yet stands */
  it("answers an organisation with no members as in standing", async () => {
    const standing = await standings.getStanding({ organizationId: empty, userId: null });

    expect(standing.organization).toBe(true);
  });
});
