/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The memberships Accept's replay reads (ADR-223): the person's enabled organizations, oldest
 * first, each with the sign-up answers it stores; one the person is switched off in is left out.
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
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const AN_HOUR_AGO = new Date(Date.now() - 3_600_000);
const TWO_HOURS_AGO = new Date(Date.now() - 7_200_000);

describe.skipIf(!DB_URL)("PrismaOrganizationMembershipRepository.findSignUpMemberships", () => {
  const namespace = `sign-up-memberships-${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:sign-up-memberships"),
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

  /** @scenario "Accept's replay reads the person's organizations with their stored sign-up answers" */
  it("answers the enabled memberships oldest first, with their sign-up answers", async () => {
    // Made newest first, so the order comes from the organizations' age, not from insertion.
    const newer = await prisma.organization.create({
      data: {
        name: "Newer Org",
        slug: `--test-${namespace}-newer`,
        signupData: { companySize: "1-10", yourRole: "engineer" },
        createdAt: AN_HOUR_AGO,
      },
    });
    const older = await prisma.organization.create({
      data: {
        name: "Older Org",
        slug: `--test-${namespace}-older`,
        signupData: { companySize: "11-50", yourRole: "founder" },
        primaryIntent: "LLM_OPS",
        createdAt: TWO_HOURS_AGO,
      },
    });
    const switchedOff = await prisma.organization.create({
      data: {
        name: "Switched Off Org",
        slug: `--test-${namespace}-off`,
        signupData: { companySize: "51-200" },
        createdAt: TWO_HOURS_AGO,
      },
    });
    organizationIds.push(newer.id, older.id, switchedOff.id);
    const person = await prisma.user.create({
      data: { email: `person-${namespace}@test.com`, name: "Person" },
    });
    userIds.push(person.id);
    await prisma.organizationUser.createMany({
      data: [
        { userId: person.id, organizationId: newer.id, role: OrganizationUserRole.MEMBER },
        { userId: person.id, organizationId: older.id, role: OrganizationUserRole.ADMIN },
        {
          userId: person.id,
          organizationId: switchedOff.id,
          role: OrganizationUserRole.MEMBER,
          disabledAt: AN_HOUR_AGO,
        },
      ],
    });

    const memberships = await repository.findSignUpMemberships(person.id);

    expect(memberships).toEqual([
      {
        organizationId: older.id,
        organizationName: "Older Org",
        role: OrganizationUserRole.ADMIN,
        signUpData: { companySize: "11-50", yourRole: "founder" },
        primaryIntent: "LLM_OPS",
      },
      {
        organizationId: newer.id,
        organizationName: "Newer Org",
        role: OrganizationUserRole.MEMBER,
        signUpData: { companySize: "1-10", yourRole: "engineer" },
        primaryIntent: null,
      },
    ]);
  });
});
