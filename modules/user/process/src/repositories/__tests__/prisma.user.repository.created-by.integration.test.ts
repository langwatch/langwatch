/**
 * @vitest-environment node
 * A mint through the real Prisma client stores who created the account and stamps that actor on
 * the created fact it commits; the inbox read answers it (ADR-221 v11: directories are exempt).
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import { randomUUID } from "node:crypto";

import { PrismaProcessStore } from "@langwatch/eventing/server";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, describe, expect, it } from "vitest";

import { userFactsAppend } from "../../rules/user-lifecycle-outbox.rules.ts";
import { PrismaUserRepository } from "../prisma/prisma.user.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const SCIM = { type: "system", id: "system:scim" } as const;

describe.skipIf(!DB_URL)("PrismaUserRepository mints", () => {
  const namespace = randomUUID().replaceAll("-", "").slice(0, 8);
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:user:test:created-by"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaUserRepository.create({ prisma: connection.client });
  const outbox = PrismaProcessStore.create({ database: connection.client });
  const minted: string[] = [];

  const createdFactsOf = async (userId: string) =>
    (await outbox.findMessagesByRef({ ref: userFactsAppend({ userId, intents: [], now: 0 }).ref }))
      .filter(({ intentType }) => intentType === "recordCreated")
      .map(({ payload }) => payload);

  afterAll(async () => {
    await connection.client.processManagerOutbox.deleteMany({
      where: { projectId: { in: minted } },
    });
    await connection.client.user.deleteMany({ where: { id: { in: minted } } });
    await connection.client.$disconnect();
  });

  describe("when a directory mints an account under SCIM's actor", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("stores who created it and stamps the actor on the created fact", async () => {
      const email = `sam${namespace}+svc@acme.example`;

      const user = await repository.create({ name: "Svc", email, actor: SCIM });
      minted.push(user.id);

      await expect(
        connection.client.user.findUnique({
          where: { id: user.id },
          select: { email: true, createdBy: true },
        }),
      ).resolves.toEqual({ email, createdBy: "system:scim" });
      await expect(createdFactsOf(user.id)).resolves.toEqual([
        { tenantId: user.id, userId: user.id, occurredAt: expect.any(Number), actor: SCIM },
      ]);
    });
  });

  describe("when an account is minted with no actor", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("stores no creator and commits a created fact with no actor", async () => {
      const user = await repository.create({ name: "Kim", email: `kim${namespace}@acme.example` });
      minted.push(user.id);

      await expect(
        connection.client.user.findUnique({ where: { id: user.id }, select: { createdBy: true } }),
      ).resolves.toEqual({ createdBy: null });
      await expect(createdFactsOf(user.id)).resolves.toEqual([
        { tenantId: user.id, userId: user.id, occurredAt: expect.any(Number) },
      ]);
    });
  });

  describe("when the inbox both accounts share is looked up", () => {
    /** @scenario "A directory-provisioned account on a taken inbox stays active" */
    it("answers who created each holder", async () => {
      const sam = await repository.create({ name: "Sam", email: `ann${namespace}@acme.example` });
      minted.push(sam.id);
      const svc = await repository.create({
        name: "Svc",
        email: `ann${namespace}+svc@acme.example`,
        actor: SCIM,
      });
      minted.push(svc.id);

      await expect(
        repository.findInboxHolders({ inbox: `ann${namespace}@acme.example` }),
      ).resolves.toEqual([
        { userId: sam.id, email: `ann${namespace}@acme.example`, createdBy: null },
        { userId: svc.id, email: `ann${namespace}+svc@acme.example`, createdBy: "system:scim" },
      ]);
    });
  });
});
