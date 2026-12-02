/**
 * @vitest-environment node
 * The banned domain reads and writes through the real Prisma client and tenancy guard: the table
 * is platform-wide, so the guard has to admit every statement without a tenant.
 * @see specs/auth/sign-up-banned-domains.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { nowInstant } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaBannedEmailDomainRepository } from "../prisma.banned-email-domain.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("PrismaBannedEmailDomainRepository", () => {
  const namespace = nanoid(8)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "x");
  const banned = `spam-${namespace}.example`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:banned-email-domain-repository"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaBannedEmailDomainRepository.create(connection.client);

  const row = (domain: string) => ({
    id: `banned_${nanoid(10)}`,
    domain,
    reason: "Sign-up wave",
    bannedById: "user_ops",
    via: "ops" as const,
    staffAccessRequestId: null,
    createdAt: nowInstant(),
  });

  afterAll(async () => {
    await repository.deleteByDomain({ domain: banned });
    await repository.deleteByDomain({ domain: `other-${banned}` });
    await connection.client.$disconnect();
  });

  /** @scenario "The banned domain read finds a domain by any of its parents" */
  it("finds a listed domain among the candidates, and none for a look-alike", async () => {
    await expect(repository.createAll({ rows: [row(banned)] })).resolves.toEqual({
      created: true,
    });

    const found = await repository.findAnyOf({ domains: [`mx.${banned}`, banned] });
    expect(found.map(({ domain }) => domain)).toEqual([banned]);
    await expect(repository.findAnyOf({ domains: [`not${banned}`] })).resolves.toEqual([]);
  });

  it("refuses a domain already listed and writes none of its batch", async () => {
    await expect(
      repository.createAll({ rows: [row(`other-${banned}`), row(banned)] }),
    ).resolves.toEqual({ created: false, duplicate: banned });
    await expect(repository.findAnyOf({ domains: [`other-${banned}`] })).resolves.toEqual([]);
  });

  it("deletes a listed domain once", async () => {
    await expect(repository.deleteByDomain({ domain: banned })).resolves.toBe(true);
    await expect(repository.deleteByDomain({ domain: banned })).resolves.toBe(false);
  });
});
