/**
 * @vitest-environment node
 * The inbox read through the real Prisma client and tenancy guard: `User` is platform-wide, and
 * the statement finds an inbox under any stored spelling of it, matching `_` and `%` literally.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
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

describe.skipIf(!DB_URL)("PrismaUserRepository inboxes", () => {
  const namespace = randomUUID().replaceAll("-", "").slice(0, 8);
  const john = { id: `user_john_${namespace}`, email: `J.Ohn.${namespace}@GMail.com` };
  const anna = { id: `user_anna_${namespace}`, email: `anna${namespace}+old@googlemail.com` };
  const elsewhere = { id: `user_jo_${namespace}`, email: `j.ohn.${namespace}@outlook.example` };
  const sam = { id: `user_sam_${namespace}`, email: `Sam${namespace}+A@Mailbox.example` };
  const underscore = { id: `user_sx_${namespace}`, email: `s_m${namespace}+b@mailbox.example` };
  const lookalike = { id: `user_sxm_${namespace}`, email: `sxm${namespace}+c@mailbox.example` };
  const tagOnly = { id: `user_tag_${namespace}`, email: `+foo@tags${namespace}.example` };
  const users = [john, anna, elsewhere, sam, underscore, lookalike, tagOnly];
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:user:test:inbox-holders"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaUserRepository.create({ prisma: connection.client });

  beforeAll(async () => {
    for (const user of users) await connection.client.user.create({ data: user });
  });

  afterAll(async () => {
    await connection.client.user.deleteMany({
      where: { id: { in: users.map((user) => user.id) } },
    });
    await connection.client.$disconnect();
  });

  /** @scenario "The account lookup finds an inbox under any stored spelling" */
  it("answers each inbox's account as stored, and none for another inbox", async () => {
    const holders = (inbox: string) => repository.findInboxHolders({ inbox });

    await expect(holders(`john${namespace}@gmail.com`)).resolves.toEqual([
      { userId: john.id, email: john.email, createdBy: null },
    ]);
    await expect(holders(`anna${namespace}@gmail.com`)).resolves.toEqual([
      { userId: anna.id, email: anna.email, createdBy: null },
    ]);
    await expect(holders(`sam${namespace}@mailbox.example`)).resolves.toEqual([
      { userId: sam.id, email: sam.email, createdBy: null },
    ]);
    await expect(holders(`s_m${namespace}@mailbox.example`)).resolves.toEqual([
      { userId: underscore.id, email: underscore.email, createdBy: null },
    ]);
    await expect(holders(`samx${namespace}@mailbox.example`)).resolves.toEqual([]);
    await expect(holders(`johnny${namespace}@gmail.com`)).resolves.toEqual([]);
  });

  it("agrees with inboxOf on a tag-only address and on a dotted name off Gmail", async () => {
    const holders = (inbox: string) => repository.findInboxHolders({ inbox });

    await expect(holders(`@tags${namespace}.example`)).resolves.toEqual([
      { userId: tagOnly.id, email: tagOnly.email, createdBy: null },
    ]);
    await expect(holders(`j.ohn.${namespace}@outlook.example`)).resolves.toEqual([
      { userId: elsewhere.id, email: elsewhere.email, createdBy: null },
    ]);
    await expect(holders(`john${namespace}@outlook.example`)).resolves.toEqual([]);
  });
});
