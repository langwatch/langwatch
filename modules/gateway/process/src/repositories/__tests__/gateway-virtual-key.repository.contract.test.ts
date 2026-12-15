/**
 * @vitest-environment node
 * `findUnrevokedOfUser` answers alike on memory and Postgres: it lists only the person's USER keys,
 * never a product-managed LANGY or CONNECT key, since it decides what a suspension revokes.
 * @see modules/gateway/specs/gateway-virtual-key-suspension.feature
 */
import type { VirtualKeyPurpose } from "@langwatch/gateway-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { nanoid } from "nanoid";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../app/__tests__/gateway-prisma.fixture.ts";
import type { GatewayVirtualKeyRepository } from "../gateway-virtual-key.repository.ts";
import { MemoryGatewayVirtualKeyRepository } from "../memory/memory.gateway-virtual-key.repository.ts";
import { MemoryGatewayStore } from "../memory/memory.gateway.store.ts";
import { PrismaGatewayVirtualKeyRepository } from "../prisma/prisma.virtual-key.repository.ts";

type KeySeed = {
  organizationId: string;
  userId: string;
  purpose: VirtualKeyPurpose;
  principalUserId?: string;
  lineageUserId?: string;
};

type VirtualKeyBackend = {
  /** Answers the read under test. */
  repository: Pick<GatewayVirtualKeyRepository, "findUnrevokedOfUser" | "revoke">;
  /** Makes a live key of `purpose` the user created in the organization; answers its id. */
  keyOf: (input: KeySeed) => Promise<string>;
  /** Makes an organization the keys can live in; answers its id. */
  organization: () => Promise<string>;
};

function contractCases(backend: () => VirtualKeyBackend): void {
  describe("when the person holds a USER, a LANGY and a CONNECT key", () => {
    it("lists only the USER key", async () => {
      const { repository, keyOf, organization } = backend();
      const organizationId = await organization();
      const userId = `usr-${nanoid(8)}`;
      const userKey = await keyOf({ organizationId, userId, purpose: "USER" });
      await keyOf({ organizationId, userId, purpose: "LANGY" });
      await keyOf({ organizationId, userId, purpose: "CONNECT" });

      const keys = await repository.findUnrevokedOfUser({
        organizationIds: [organizationId],
        userId,
      });

      expect(keys.map(({ id }) => id)).toEqual([userKey]);
    });
  });

  describe("when one of the person's USER keys is revoked", () => {
    it("leaves the revoked key out", async () => {
      const { repository, keyOf, organization } = backend();
      const organizationId = await organization();
      const userId = `usr-${nanoid(8)}`;
      const live = await keyOf({ organizationId, userId, purpose: "USER" });
      const revoked = await keyOf({ organizationId, userId, purpose: "USER" });
      await repository.revoke({ id: revoked, organizationId, revokedById: userId });

      const keys = await repository.findUnrevokedOfUser({
        organizationIds: [organizationId],
        userId,
      });

      expect(keys.map(({ id }) => id)).toEqual([live]);
    });
  });

  describe("when another user created a USER key the person holds", () => {
    let held: VirtualKeyBackend;
    let organizationId: string;
    let userId: string;

    beforeEach(async () => {
      held = backend();
      organizationId = await held.organization();
      userId = `usr-${nanoid(8)}`;
    });

    it("lists a key whose principal is the person", async () => {
      const key = await held.keyOf({
        organizationId,
        userId: `usr-${nanoid(8)}`,
        purpose: "USER",
        principalUserId: userId,
      });

      const keys = await held.repository.findUnrevokedOfUser({
        organizationIds: [organizationId],
        userId,
      });

      expect(keys.map(({ id }) => id)).toEqual([key]);
    });

    it("lists a key the person only matches through its lineage", async () => {
      const key = await held.keyOf({
        organizationId,
        userId: `usr-${nanoid(8)}`,
        purpose: "USER",
        lineageUserId: userId,
      });

      const keys = await held.repository.findUnrevokedOfUser({
        organizationIds: [organizationId],
        userId,
      });

      expect(keys.map(({ id }) => id)).toEqual([key]);
    });
  });
}

function keyInput(input: KeySeed) {
  const id = `vk-${input.purpose.toLowerCase()}-${nanoid(8)}`;
  return {
    id,
    organizationId: input.organizationId,
    name: `${id} name`,
    hashedSecret: `hash-${id}`,
    displayPrefix: "vk-lw-test",
    config: {},
    createdById: input.userId,
    principalUserId: input.principalUserId,
    lineageUserId: input.lineageUserId,
    scopes: [],
    purpose: input.purpose,
  };
}

function memoryBackend(): VirtualKeyBackend {
  const repository = MemoryGatewayVirtualKeyRepository.create(MemoryGatewayStore.create());
  return {
    repository,
    keyOf: async (input) => (await repository.create(keyInput(input))).id,
    organization: async () => `org-${nanoid(8)}`,
  };
}

describe("given the memory virtual key repository", () => {
  contractCases(memoryBackend);
});

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// Built only with a test database, so a run without one opens no pool.
const seeding = DB_URL ? createGatewayTestPrismaConnection(DB_URL) : null;
const guarded = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

describe.skipIf(guarded === null)("given the Postgres virtual key repository", () => {
  const prisma = seeding?.client as PrismaClient;
  const seeder = PrismaGatewayVirtualKeyRepository.create(prisma);
  const repository = PrismaGatewayVirtualKeyRepository.create(guarded?.client as PrismaClient);
  const organizationIds: string[] = [];

  afterAll(async () => {
    await prisma.virtualKey.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    if (seeding) await PrismaShutdownService.create().shutdown(seeding);
    if (guarded) await PrismaShutdownService.create().shutdown(guarded);
  });

  contractCases(() => ({
    repository,
    keyOf: async (input) => (await seeder.create(keyInput(input))).id,
    organization: async () => {
      const id = `org-vk-contract-${nanoid(8)}`.toLowerCase();
      await prisma.organization.create({ data: { id, name: id, slug: id } });
      organizationIds.push(id);
      return id;
    },
  }));
});
