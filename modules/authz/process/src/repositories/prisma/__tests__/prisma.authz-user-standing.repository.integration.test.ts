/**
 * @vitest-environment node
 * The one standing statement credentials are held to (ADR-210), on real Postgres: authz's own
 * standing table, and the memberships and grants it already reads.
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
  const emptied = `org-emptied-${ns}`;
  const developers = `org-developers-${ns}`;
  const alice = `alice-${ns}`;
  const bob = `bob-${ns}`;
  const carol = `carol-${ns}`;
  const dave = `dave-${ns}`;
  const dana = `dana-${ns}`;
  const people = [alice, bob, carol, dave, dana];
  const organizations = [shared, alone, empty, emptied, developers];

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
    // Dave was the one member of `emptied` and was removed: no seat, only his revoked grant.
    await prisma.grant.create({
      data: {
        id: `grant-${dave}`,
        organizationId: emptied,
        principalType: "USER",
        principalId: dave,
        roleKey: "admin",
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: emptied,
        occurredAt: new Date(),
        revokedAt: new Date(),
        revokedReason: "organization membership removed",
      },
    });
    // Dana held a Developer seat in `developers`; her one grant was on her personal team.
    await prisma.grant.create({
      data: {
        id: `grant-${dana}`,
        organizationId: developers,
        principalType: "USER",
        principalId: dana,
        roleKey: "admin",
        source: "grants-service",
        scopeType: "TEAM",
        scopeId: `personal-team-${dana}`,
        occurredAt: new Date(),
        revokedAt: new Date(),
        revokedReason: "organization membership removed",
      },
    });
  });

  afterAll(async () => {
    await prisma.$executeRaw`
      ${skipTenantCheck({
        // Removes this suite's grant rows, which span the organisations it made.
        SKIP_TENANT_CHECK: true,
      })}
      DELETE FROM "Grant" WHERE "organizationId" = ANY(${organizations})
    `;
    await prisma.$executeRaw`
      ${skipTenantCheck({
        // Removes this suite's memberships, which span the organisations it made.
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

  /** @scenario An organisation that never had a member stands */
  it("answers an organisation that never had a member as in standing", async () => {
    const standing = await standings.getStanding({ organizationId: empty, userId: null });

    expect(standing.organization).toBe(true);
  });

  /** @scenario An organisation whose members were all removed is suspended */
  it("answers an organisation whose one member was removed as suspended", async () => {
    const standing = await standings.getStanding({ organizationId: emptied, userId: null });

    expect(standing.organization).toBe(false);
  });

  /** @scenario A person removed from the organisation is out of standing there */
  it("holds a removed person out of standing there, and in standing where they never were", async () => {
    await expect(
      standings.getStanding({ organizationId: emptied, userId: dave }),
    ).resolves.toMatchObject({ person: false });
    await expect(
      standings.getStanding({ organizationId: shared, userId: dave }),
    ).resolves.toMatchObject({ person: true });
  });

  /** @scenario A removed Developer whose one grant was on their personal team is out of standing there */
  it("holds a removed Developer out of standing, and their emptied organisation suspended", async () => {
    await expect(
      standings.getStanding({ organizationId: developers, userId: dana }),
    ).resolves.toEqual({ person: false, organization: false });
  });
});
