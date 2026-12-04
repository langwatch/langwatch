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

  const fixtures = {
    found: `found-${banned}`,
    batch: `batch-${banned}`,
    beside: `beside-${banned}`,
    deleted: `deleted-${banned}`,
    raced: `raced-${banned}`,
    rest: `rest-${banned}`,
  };

  afterAll(async () => {
    for (const domain of Object.values(fixtures)) await repository.deleteByDomain({ domain });
    await connection.client.$disconnect();
  });

  /** @scenario "The banned domain read finds a domain by any of its parents" */
  it("finds a listed domain among the candidates, and none for a look-alike", async () => {
    const domain = fixtures.found;
    await expect(repository.createAll({ rows: [row(domain)] })).resolves.toEqual({
      created: true,
    });

    const found = await repository.findAnyOf({ domains: [`mx.${domain}`, domain] });
    expect(found.map((listed) => listed.domain)).toEqual([domain]);
    await expect(repository.findAnyOf({ domains: [`not${domain}`] })).resolves.toEqual([]);
  });

  it("refuses a domain already listed and writes none of its batch", async () => {
    await repository.createAll({ rows: [row(fixtures.batch)] });

    await expect(
      repository.createAll({ rows: [row(fixtures.beside), row(fixtures.batch)] }),
    ).resolves.toEqual({ created: false, duplicate: fixtures.batch });
    await expect(repository.findAnyOf({ domains: [fixtures.beside] })).resolves.toEqual([]);
  });

  /** @scenario "An Ops ban landing while the agent's ban writes does not spend the approval" */
  it("skips a domain listed by another writer and writes the rest, in one statement", async () => {
    const first = row(fixtures.raced);
    await repository.createAll({ rows: [first] });

    const written = await repository.createUnlisted({
      rows: [row(fixtures.raced), row(fixtures.rest)],
    });

    expect(written.map(({ domain }) => domain)).toEqual([fixtures.rest]);
    const [kept] = await repository.findAnyOf({ domains: [fixtures.raced] });
    expect(kept?.id).toBe(first.id);
  });

  it("deletes a listed domain once", async () => {
    await repository.createAll({ rows: [row(fixtures.deleted)] });

    await expect(repository.deleteByDomain({ domain: fixtures.deleted })).resolves.toBe(true);
    await expect(repository.deleteByDomain({ domain: fixtures.deleted })).resolves.toBe(false);
  });
});
