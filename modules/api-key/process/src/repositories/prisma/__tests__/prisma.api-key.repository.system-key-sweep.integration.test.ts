/**
 * @vitest-environment node
 * The two fleet-wide reads behind releasing system keys' grants, on Postgres: the hourly sweep
 * answers the keys it revoked, and the release step pages revoked system keys by id.
 */
import { randomUUID } from "node:crypto";

import { LANGY_SESSION_API_KEY_NAME, WORKFLOW_RUN_API_KEY_NAME } from "@langwatch/api-key-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { type Instant, nowEpochMs, nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaApiKeyRepository } from "../prisma.api-key.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("sweeping system keys on Postgres", () => {
  const ns = `apikey-sweep-${randomUUID().slice(0, 8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:api-key:test:system-key-sweep"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const repository = PrismaApiKeyRepository.create({ prisma });
  let organizationId = "";
  const ids: Record<string, string> = {};

  const key = async (
    label: string,
    data: {
      name: string;
      isSystemManaged: boolean;
      expiresAt: Date | null;
      revokedAt?: Date;
      revocationCause?: string;
    },
  ) => {
    const row = await prisma.apiKey.create({
      data: {
        ...data,
        lookupId: `lookup-${randomUUID()}`,
        hashedSecret: `hashed-${randomUUID()}`,
        organizationId,
      },
    });
    ids[label] = row.id;
  };

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: "ACME", slug: `--${ns}` },
    });
    organizationId = organization.id;
    const past = new Date(nowEpochMs() - 60_000);
    const future = new Date(nowEpochMs() + 60 * 60_000);
    await key("elapsedLangy", {
      name: LANGY_SESSION_API_KEY_NAME,
      isSystemManaged: true,
      expiresAt: past,
    });
    await key("liveLangy", {
      name: LANGY_SESSION_API_KEY_NAME,
      isSystemManaged: true,
      expiresAt: future,
    });
    await key("customerRunNamed", {
      name: WORKFLOW_RUN_API_KEY_NAME,
      isSystemManaged: false,
      expiresAt: past,
    });
  });

  afterAll(async () => {
    await prisma.apiKey.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.$disconnect();
  });

  /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
  it("answers each key the hourly sweep revoked with its organization and lookup id", async () => {
    const revoked = await repository.revokeExpiredByName({
      name: LANGY_SESSION_API_KEY_NAME,
      now: nowInstant(),
    });

    const mine = revoked.filter((row) => row.organizationId === organizationId);
    expect(mine.map((row) => row.id)).toEqual([ids.elapsedLangy]);
    expect(mine[0]?.lookupId).toMatch(/^lookup-/);
    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id: ids.elapsedLangy! } });
    expect(row.revocationCause).toBe("expired");
  });

  /** @scenario A background step releases the grants revoked system keys still hold */
  it("pages revoked system keys by id and leaves live, pending and customer keys out", async () => {
    const now = new Date(nowEpochMs());
    const future = new Date(nowEpochMs() + 60 * 60_000);
    await key("revokedLangy", {
      name: LANGY_SESSION_API_KEY_NAME,
      isSystemManaged: true,
      expiresAt: future,
      revokedAt: now,
      revocationCause: "user",
    });
    await key("pendingLangy", {
      name: LANGY_SESSION_API_KEY_NAME,
      isSystemManaged: true,
      expiresAt: future,
      revokedAt: now,
    });
    await key("revokedCustomerRunNamed", {
      name: WORKFLOW_RUN_API_KEY_NAME,
      isSystemManaged: false,
      expiresAt: null,
      revokedAt: now,
      revocationCause: "user",
    });
    await key("longRevokedLangy", {
      name: LANGY_SESSION_API_KEY_NAME,
      isSystemManaged: true,
      expiresAt: null,
      revokedAt: new Date(nowEpochMs() - 3 * 24 * 60 * 60_000),
      revocationCause: "user",
    });
    const pagedIds = async (revokedSince?: Instant) => {
      const seen: string[] = [];
      let afterId: string | null = null;
      for (;;) {
        const page = await repository.findRevokedSystemKeysAfter({
          names: [LANGY_SESSION_API_KEY_NAME, WORKFLOW_RUN_API_KEY_NAME],
          afterId,
          limit: 200,
          now: nowInstant(),
          ...(revokedSince ? { revokedSince } : {}),
        });
        seen.push(
          ...page.filter((row) => row.organizationId === organizationId).map((row) => row.id),
        );
        if (page.length < 200) return seen;
        afterId = page[page.length - 1]!.id;
      }
    };
    const seen = await pagedIds();
    const recent = await pagedIds(nowInstant().subtract({ hours: 48 }));

    expect(recent).toContain(ids.revokedLangy);
    expect(recent).not.toContain(ids.longRevokedLangy);
    expect(seen).toEqual(expect.arrayContaining([ids.revokedLangy, ids.longRevokedLangy]));
    for (const left of [ids.pendingLangy, ids.liveLangy, ids.revokedCustomerRunNamed]) {
      expect(seen).not.toContain(left);
    }
  });
});
