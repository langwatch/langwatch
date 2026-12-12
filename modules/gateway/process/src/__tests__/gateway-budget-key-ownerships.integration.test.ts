/**
 * @vitest-environment node
 * Real Postgres: the key ownership read that decides whose personal-key spend a reader sees.
 */
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../app/__tests__/gateway-prisma.fixture.ts";
import { PrismaGatewayBudgetRepository } from "../repositories/prisma/prisma.gateway-budget.repository.ts";

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const ns = nanoid(8);
const ORG_ID = `org-kown-${ns}`;
const OTHER_ORG_ID = `org-kown-other-${ns}`;
const MEMBER_A_ID = `usr-kown-a-${ns}`;
const MEMBER_B_ID = `usr-kown-b-${ns}`;
const PERSONAL_VK = `vk-kown-personal-${ns}`;
const SHARED_VK = `vk-kown-shared-${ns}`;
const UNREQUESTED_VK = `vk-kown-unrequested-${ns}`;
const OTHER_ORG_VK = `vk-kown-other-${ns}`;

async function createVirtualKey(input: {
  id: string;
  organizationId: string;
  createdById: string;
  principalUserId?: string;
  mintedAsPersonal?: boolean;
}): Promise<void> {
  await prisma.virtualKey.create({
    data: {
      id: input.id,
      organizationId: input.organizationId,
      name: input.id,
      hashedSecret: `hash-${input.id}`,
      displayPrefix: "vk-lw-xxxxxxx",
      createdById: input.createdById,
      principalUserId: input.principalUserId ?? null,
      mintedAsPersonal: input.mintedAsPersonal ?? false,
    },
  });
}

describe.skipIf(!databaseUrl)("PrismaGatewayBudgetRepository.findScopeKeyOwnerships", () => {
  let repository: PrismaGatewayBudgetRepository;

  beforeAll(async () => {
    repository = PrismaGatewayBudgetRepository.create(prisma);

    for (const id of [ORG_ID, OTHER_ORG_ID]) {
      await prisma.organization.create({ data: { id, name: `Org ${id}`, slug: id } });
    }
    await prisma.user.create({
      data: { id: MEMBER_A_ID, email: `a-${ns}@example.com`, name: "Member A" },
    });
    await prisma.user.create({
      data: { id: MEMBER_B_ID, email: `b-${ns}@example.com`, name: "Member B" },
    });

    await createVirtualKey({
      id: PERSONAL_VK,
      organizationId: ORG_ID,
      createdById: MEMBER_A_ID,
      principalUserId: MEMBER_A_ID,
      mintedAsPersonal: true,
    });
    await createVirtualKey({ id: SHARED_VK, organizationId: ORG_ID, createdById: MEMBER_B_ID });
    await createVirtualKey({
      id: UNREQUESTED_VK,
      organizationId: ORG_ID,
      createdById: MEMBER_B_ID,
    });
    await createVirtualKey({
      id: OTHER_ORG_VK,
      organizationId: OTHER_ORG_ID,
      createdById: MEMBER_A_ID,
      principalUserId: MEMBER_A_ID,
      mintedAsPersonal: true,
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.virtualKey.deleteMany({
      where: { organizationId: { in: [ORG_ID, OTHER_ORG_ID] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [MEMBER_A_ID, MEMBER_B_ID] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_ID, OTHER_ORG_ID] } } });
  }, 60_000);

  describe("given a personal key and a shared key in the organization", () => {
    describe("when both ids are asked for", () => {
      it("returns exactly those two keys, each with its stored ownership", async () => {
        const owners = await repository.findScopeKeyOwnerships({
          organizationId: ORG_ID,
          virtualKeyIds: [PERSONAL_VK, SHARED_VK],
        });

        expect(owners).toEqual(
          new Map([
            [
              PERSONAL_VK,
              { principalUserId: MEMBER_A_ID, mintedAsPersonal: true, createdById: MEMBER_A_ID },
            ],
            [
              SHARED_VK,
              { principalUserId: null, mintedAsPersonal: false, createdById: MEMBER_B_ID },
            ],
          ]),
        );
      });
    });
  });

  describe("given a key that belongs to another organization", () => {
    describe("when its id is asked for under the first organization", () => {
      it("leaves it out", async () => {
        const owners = await repository.findScopeKeyOwnerships({
          organizationId: ORG_ID,
          virtualKeyIds: [OTHER_ORG_VK, SHARED_VK],
        });

        expect(owners).toEqual(
          new Map([
            [
              SHARED_VK,
              { principalUserId: null, mintedAsPersonal: false, createdById: MEMBER_B_ID },
            ],
          ]),
        );
      });
    });
  });

  describe("given an id no key carries and a key nobody asked for", () => {
    describe("when the unknown id is asked for beside a real one", () => {
      it("returns only the real key, neither the unknown id nor the unrequested key", async () => {
        const owners = await repository.findScopeKeyOwnerships({
          organizationId: ORG_ID,
          virtualKeyIds: [`vk-kown-missing-${ns}`, PERSONAL_VK],
        });

        expect(owners).toEqual(
          new Map([
            [
              PERSONAL_VK,
              { principalUserId: MEMBER_A_ID, mintedAsPersonal: true, createdById: MEMBER_A_ID },
            ],
          ]),
        );
      });
    });
  });

  describe("given an empty list of ids", () => {
    describe("when the ownerships are read", () => {
      it("returns an empty map", async () => {
        const owners = await repository.findScopeKeyOwnerships({
          organizationId: ORG_ID,
          virtualKeyIds: [],
        });

        expect(owners).toEqual(new Map());
      });
    });
  });
});
