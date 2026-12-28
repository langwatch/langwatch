/**
 * A member's group ids: exactly their groups in the organization asked about.
 * @vitest-environment node
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaGroupRepository } from "../prisma.group.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaGroupRepository member group ids", () => {
  const namespace = `member-group-ids-${nanoid(8)}`;
  const organizationId = `${namespace}-organization`;
  const otherOrganizationId = `${namespace}-other-organization`;
  const ungroupedId = `${namespace}-ungrouped`;
  const singleId = `${namespace}-single`;
  const severalId = `${namespace}-several`;
  const firstGroupId = `${namespace}-first`;
  const secondGroupId = `${namespace}-second`;
  const foreignGroupId = `${namespace}-foreign`;
  const userIds = [ungroupedId, singleId, severalId];
  const organizationIds = [organizationId, otherOrganizationId];

  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:member-group-ids"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const repository = PrismaGroupRepository.create(prisma);

  beforeAll(async () => {
    for (const id of organizationIds) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    for (const id of userIds) {
      await prisma.user.create({ data: { id, email: `${id}@example.com`, name: id } });
    }
    for (const [id, owner, name] of [
      [firstGroupId, organizationId, "A first group"],
      [secondGroupId, organizationId, "B second group"],
      [foreignGroupId, otherOrganizationId, "A foreign group"],
    ] as const) {
      await prisma.group.create({ data: { id, organizationId: owner, name, slug: id } });
    }
    for (const [userId, groupId] of [
      [singleId, secondGroupId],
      [severalId, firstGroupId],
      [severalId, secondGroupId],
      [severalId, foreignGroupId],
    ] as const) {
      await prisma.groupMembership.create({ data: { userId, groupId } });
    }
  });

  afterAll(async () => {
    await prisma.groupMembership.deleteMany({
      where: { groupId: { in: [firstGroupId, secondGroupId, foreignGroupId] } },
    });
    for (const id of organizationIds) {
      await prisma.group.deleteMany({ where: { organizationId: id } });
    }
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await connection.closeOnce();
  });

  describe("when the ids of each person's groups are read for one organization", () => {
    /** @scenario "A member's group ids stay inside the organization asked about" */
    it.each([
      { person: "in no group", userId: ungroupedId, expected: [] },
      { person: "in one group", userId: singleId, expected: [secondGroupId] },
      {
        person: "in several groups, one of them in another organization",
        userId: severalId,
        expected: [firstGroupId, secondGroupId],
      },
    ])("answers exactly the groups of a person $person", async ({ userId, expected }) => {
      await expect(repository.findIdsForMember({ organizationId, userId })).resolves.toEqual(
        expected,
      );

      const listed = await repository.findForMember({ organizationId, userId });
      expect(listed.map((group) => group.id)).toEqual(expected);
    });

    it("answers only the other organization's group when that one is asked about", async () => {
      await expect(
        repository.findIdsForMember({ organizationId: otherOrganizationId, userId: severalId }),
      ).resolves.toEqual([foreignGroupId]);
    });
  });
});
