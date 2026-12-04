/**
 * @vitest-environment node
 * The existence query the door's ownerless-key check asks, against a real Postgres: one row
 * read, whatever the organisation's size (ADR-210 decision 4). The memory twin answers alike in
 * repositories/__tests__/confirmed-active-member.repository.contract.test.ts.
 * @see packages/api/specs/email-confirmed-door.feature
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

describe.skipIf(!DB_URL)("given organizations whose members have and have not confirmed", () => {
  const run = `confirmed-member-${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:confirmed-member"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaOrganizationMembershipRepository.create({
    database: prisma,
    cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
    grants: createApiFixture<AuthzGrantsService>({}),
  });

  const organizationIds: string[] = [];

  async function organizationWith(
    label: string,
    members: readonly { confirmed: boolean; disabled?: boolean; deactivated?: boolean }[],
  ): Promise<string> {
    const { id } = await prisma.organization.create({
      data: { name: `${run}-${label}`, slug: `${run}-${label}` },
    });
    organizationIds.push(id);
    for (const [index, member] of members.entries()) {
      const user = await prisma.user.create({
        data: {
          email: `${label}-${index}@${run}.test`,
          emailVerified: member.confirmed,
          deactivatedAt: member.deactivated ? new Date() : null,
        },
      });
      await prisma.organizationUser.create({
        data: {
          userId: user.id,
          organizationId: id,
          role: OrganizationUserRole.MEMBER,
          disabledAt: member.disabled ? new Date() : null,
        },
      });
    }
    return id;
  }

  afterAll(async () => {
    for (const organizationId of organizationIds) {
      await prisma.organizationUser.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    await prisma.user.deleteMany({ where: { email: { endsWith: `@${run}.test` } } });
    await prisma.$disconnect();
  });

  describe("when only disabled, deactivated or unconfirmed members exist", () => {
    /** @scenario "An ownerless project key is refused when its organization holds no confirmed member" */
    it("answers false, and a confirmed member of another organization does not count", async () => {
      const lonely = await organizationWith("lonely", [
        { confirmed: false },
        { confirmed: true, disabled: true },
        { confirmed: true, deactivated: true },
      ]);
      await organizationWith("elsewhere", [{ confirmed: true }]);

      await expect(repository.hasConfirmedActiveMember({ organizationId: lonely })).resolves.toBe(
        false,
      );
    });
  });

  describe("when one enabled, active member has confirmed", () => {
    /** @scenario "An ownerless project key passes when its organization holds a confirmed member" */
    it("answers true", async () => {
      const vouched = await organizationWith("vouched", [
        { confirmed: false },
        { confirmed: true },
      ]);

      await expect(repository.hasConfirmedActiveMember({ organizationId: vouched })).resolves.toBe(
        true,
      );
    });
  });
});
