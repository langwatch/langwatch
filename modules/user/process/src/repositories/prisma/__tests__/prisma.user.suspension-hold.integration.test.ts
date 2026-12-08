/**
 * @vitest-environment node
 * A suspension's hold against a real Postgres: it belongs to the suspension that set it (ADR-209).
 * @see modules/user/specs/user.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaUserRepository } from "../prisma.user.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = `suspension-hold-${randomUUID()}`;
const AT = Temporal.Instant.from("2026-11-30T10:00:00Z");

describe.skipIf(!databaseUrl)("given an account held by one suspension, then a newer one", () => {
  let connection: PrismaConnection;
  let userId: string;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:user-suspension-hold:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    userId = (await connection.client.user.create({ data: { email: `held@${RUN}.test` } })).id;
  });

  afterAll(async () => {
    try {
      await connection.client.user.deleteMany({ where: { email: { contains: RUN } } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "A hold belongs to the suspension that set it" */
  it("keeps the hold when the older suspension releases, and clears it for the newer one", async () => {
    const users = PrismaUserRepository.create({ prisma: connection.client });
    await users.holdForSuspension({ id: userId, suspensionId: "suspension_a", heldAt: AT });
    await users.holdForSuspension({
      id: userId,
      suspensionId: "suspension_b",
      heldAt: AT.add({ minutes: 1 }),
    });

    await users.releaseSuspensionHold({ id: userId, suspensionId: "suspension_a" });
    await expect(users.isSuspensionHeld(userId)).resolves.toBe(true);

    await users.releaseSuspensionHold({ id: userId, suspensionId: "suspension_b" });
    await expect(users.isSuspensionHeld(userId)).resolves.toBe(false);
  });

  /** @scenario "A hold changes hands only from the suspension holding it" */
  it("hands the hold over only from the suspension that holds it", async () => {
    const users = PrismaUserRepository.create({ prisma: connection.client });
    await users.holdForSuspension({ id: userId, suspensionId: "suspension_c", heldAt: AT });

    const handOver = { id: userId, suspensionId: "suspension_b", heldAt: AT };
    await users.holdForSuspension({ ...handOver, from: "suspension_a" });
    await users.releaseSuspensionHold({ id: userId, suspensionId: "suspension_b" });
    await expect(users.isSuspensionHeld(userId)).resolves.toBe(true);

    await users.holdForSuspension({ ...handOver, from: "suspension_c" });
    await users.releaseSuspensionHold({ id: userId, suspensionId: "suspension_c" });
    await expect(users.isSuspensionHeld(userId)).resolves.toBe(true);
    await users.releaseSuspensionHold({ id: userId, suspensionId: "suspension_b" });
    await expect(users.isSuspensionHeld(userId)).resolves.toBe(false);
  });
});
