/**
 * @vitest-environment node
 * Ending a person's sessions up to a moment leaves the ones created after it in Postgres.
 * @see specs/identity/domain-auto-join.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { fromDate } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PrismaAuthSessionRepository } from "../prisma.auth-session.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const userId = "test-session-delete-all-" + randomUUID();
const until = new Date();

describe.skipIf(!databaseUrl)("Prisma auth sessions deleted for a person", () => {
  let connection: PrismaConnection;
  let repository: PrismaAuthSessionRepository;

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:auth:test:session-delete-all"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    repository = PrismaAuthSessionRepository.create({ prisma: connection.client });
    await connection.client.user.create({
      data: { id: userId, email: userId + "@example.com", name: "Sam" },
    });
  });

  beforeEach(async () => {
    for (const [name, offset] of [
      ["before", -1],
      ["at", 0],
      ["after", 1],
    ] as const) {
      await connection.client.session.create({
        data: {
          id: userId + "-" + name,
          sessionToken: userId + "-" + name + "-token",
          userId,
          expires: new Date(until.getTime() + 60_000),
          createdAt: new Date(until.getTime() + offset),
        },
      });
    }
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.client.session.deleteMany({ where: { userId } });
    await connection.client.user.deleteMany({ where: { id: userId } });
    await connection.closeOnce();
  });

  /** @scenario "The limit passing while the sessions are being ended spares the sign-in's own" */
  it("keeps the one created after the moment, and deletes every one without a moment", async () => {
    const deleted = await repository.deleteAllForUser({ userId, createdUntil: fromDate(until) });
    const left = await repository.findForUser({ userId });

    expect(deleted).toBe(2);
    expect(left.map(({ id }) => id)).toEqual([userId + "-after"]);
    await expect(repository.deleteAllForUser({ userId })).resolves.toBe(1);
  });
});
