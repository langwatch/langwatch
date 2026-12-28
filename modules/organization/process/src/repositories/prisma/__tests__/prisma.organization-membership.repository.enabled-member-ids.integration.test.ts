/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The members a key with no person behind it answers for (ADR-223 decision 3): enabled ones only,
 * never a disabled member or one admitted disabled to wait for a seat, on memory and Postgres.
 */
import type { AuthzGrantsService } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationUserRole, type PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../memory/memory.organization.database.ts";
import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const AN_HOUR_AGO = new Date(Date.now() - 3_600_000);
const THEN = Temporal.Instant.from("2026-12-04T12:00:00Z");

describe("MemoryOrganizationMembershipRepository.findEnabledMemberUserIds", () => {
  /** @scenario "A key with no person behind it is not held by a disabled member of its organization" */
  it("answers the enabled members only", async () => {
    const memory = MemoryOrganizationDatabase.create();
    const row = { organizationId: "org_acme", createdAt: THEN, updatedAt: THEN };
    memory.organizationUsers.push(
      { ...row, userId: "user_admin", role: OrganizationUserRole.ADMIN, disabledAt: null },
      { ...row, userId: "user_member", role: OrganizationUserRole.MEMBER, disabledAt: null },
      {
        ...row,
        userId: "user_disabled",
        role: OrganizationUserRole.MEMBER,
        disabledAt: THEN,
      },
      {
        ...row,
        userId: "user_waiting",
        role: OrganizationUserRole.MEMBER,
        disabledAt: THEN,
        seatPendingSince: THEN,
      },
      {
        ...row,
        organizationId: "org_other",
        userId: "user_elsewhere",
        role: OrganizationUserRole.MEMBER,
        disabledAt: null,
      },
    );
    const repository = MemoryOrganizationMembershipRepository.create({ memory });

    const ids = await repository.findEnabledMemberUserIds({ organizationId: "org_acme" });

    expect(ids.toSorted()).toEqual(["user_admin", "user_member"]);
  });
});

describe.skipIf(!DB_URL)("PrismaOrganizationMembershipRepository.findEnabledMemberUserIds", () => {
  const namespace = `enabled-member-ids-${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:enabled-member-ids"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaOrganizationMembershipRepository.create({
    database: prisma,
    cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
    grants: createApiFixture<AuthzGrantsService>(),
  });
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  afterAll(async () => {
    try {
      await prisma.organizationUser.deleteMany({
        where: { organizationId: { in: organizationIds } },
      });
      await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "A key with no person behind it is not held by a disabled member of its organization" */
  it("answers the enabled members only", async () => {
    const organization = await prisma.organization.create({
      data: { name: "Enabled Members Org", slug: `--test-${namespace}` },
    });
    organizationIds.push(organization.id);
    const [admin, member, disabled, waiting] = await Promise.all(
      ["admin", "member", "disabled", "waiting"].map((name) =>
        prisma.user.create({ data: { email: `${name}-${namespace}@test.com`, name } }),
      ),
    );
    if (!admin || !member || !disabled || !waiting) throw new Error("users were not created");
    userIds.push(admin.id, member.id, disabled.id, waiting.id);
    const organizationId = organization.id;
    await prisma.organizationUser.createMany({
      data: [
        { userId: admin.id, organizationId, role: OrganizationUserRole.ADMIN },
        { userId: member.id, organizationId, role: OrganizationUserRole.MEMBER },
        {
          userId: disabled.id,
          organizationId,
          role: OrganizationUserRole.MEMBER,
          disabledAt: AN_HOUR_AGO,
        },
        {
          userId: waiting.id,
          organizationId,
          role: OrganizationUserRole.MEMBER,
          disabledAt: AN_HOUR_AGO,
          seatPendingSince: AN_HOUR_AGO,
        },
      ],
    });

    const ids = await repository.findEnabledMemberUserIds({ organizationId });

    expect(ids.toSorted()).toEqual([admin.id, member.id].toSorted());
  });
});
