/**
 * @vitest-environment node
 * The hourly sweep's revoke on Postgres stamps each elapsed key "expired", so a later
 * suspension, which takes only keys with no cause, leaves it as it was.
 */
import { randomUUID } from "node:crypto";

import { WORKFLOW_RUN_API_KEY_NAME } from "@langwatch/api-key-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { fromDate } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaApiKeyRepository } from "../prisma.api-key.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("sweeping elapsed system keys on Postgres", () => {
  const ns = `apikey-reap-${randomUUID().slice(0, 8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:api-key:test:reap"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaApiKeyRepository.create({ prisma });
  let organizationId = "";
  let elapsedId = "";

  beforeAll(async () => {
    organizationId = (await prisma.organization.create({ data: { name: "ACME", slug: `--${ns}` } }))
      .id;
    elapsedId = (
      await prisma.apiKey.create({
        data: {
          name: WORKFLOW_RUN_API_KEY_NAME,
          lookupId: `lookup-${randomUUID()}`,
          hashedSecret: `hashed-${randomUUID()}`,
          organizationId,
          userId: `user-${ns}`,
          isSystemManaged: true,
          expiresAt: new Date(Date.now() - 60_000),
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.apiKey.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  describe("given an elapsed workflow run key", () => {
    describe("when the sweep revokes it and the person is then suspended", () => {
      it("keeps the cause expired", async () => {
        await repository.revokeExpiredByName({
          name: WORKFLOW_RUN_API_KEY_NAME,
          now: fromDate(new Date()),
          systemManagedOnly: true,
        });
        await repository.revokeForSuspension({
          userId: `user-${ns}`,
          organizationIds: [organizationId],
          cause: "suspended",
        });

        const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: elapsedId } });
        expect(row.revokedAt).not.toBeNull();
        expect(row.revocationCause).toBe("expired");
      });
    });
  });
});
