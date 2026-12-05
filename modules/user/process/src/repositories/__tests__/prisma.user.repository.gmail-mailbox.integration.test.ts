/**
 * @vitest-environment node
 * The Gmail mailbox read through the real Prisma client and tenancy guard: `User` is platform-wide,
 * and the statement finds a mailbox under any stored spelling of it.
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaUserRepository } from "../prisma/prisma.user.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaUserRepository Gmail mailboxes", () => {
  const namespace = randomUUID().replaceAll("-", "").slice(0, 8);
  const john = { id: `user_john_${namespace}`, email: `J.Ohn.${namespace}@GMail.com` };
  const anna = { id: `user_anna_${namespace}`, email: `anna${namespace}+old@googlemail.com` };
  const elsewhere = { id: `user_jo_${namespace}`, email: `j.ohn.${namespace}@outlook.example` };
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:user:test:gmail-mailbox-holders"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaUserRepository.create({ prisma: connection.client });

  beforeAll(async () => {
    for (const user of [john, anna, elsewhere]) await connection.client.user.create({ data: user });
  });

  afterAll(async () => {
    await connection.client.user.deleteMany({
      where: { id: { in: [john.id, anna.id, elsewhere.id] } },
    });
    await connection.client.$disconnect();
  });

  /** @scenario "The account lookup finds a mailbox under any stored spelling" */
  it("answers each mailbox's account as stored, and none for another mailbox", async () => {
    await expect(
      repository.findGmailMailboxHolders({ mailbox: `john${namespace}@gmail.com` }),
    ).resolves.toEqual([{ userId: john.id, email: john.email }]);
    await expect(
      repository.findGmailMailboxHolders({ mailbox: `anna${namespace}@gmail.com` }),
    ).resolves.toEqual([{ userId: anna.id, email: anna.email }]);
    await expect(
      repository.findGmailMailboxHolders({ mailbox: `johnny${namespace}@gmail.com` }),
    ).resolves.toEqual([]);
  });
});
