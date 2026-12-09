/**
 * @vitest-environment node
 * The plus-address allowlist through the real Prisma client and tenancy guard: platform-wide, so
 * the guard admits every statement without a tenant. The migration that creates the table seeds
 * langwatch.ai, and running it again changes nothing. The memory twin's contract runs here too.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import { readFile } from "node:fs/promises";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import { nowInstant } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { describePlusAddressDomainRepositoryContract } from "../../__tests__/plus-address-domain.repository.contract.ts";
import { PrismaPlusAddressDomainRepository } from "../prisma.plus-address-domain.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = nanoid(8)
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "x");
const MIGRATION = new URL(
  "../../../../../../../packages/prisma-client/prisma/migrations/20261204190000_plus_address_domain/migration.sql",
  import.meta.url,
);

describe.skipIf(!DB_URL)("PrismaPlusAddressDomainRepository", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:plus-address-domain-repository"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const repository = PrismaPlusAddressDomainRepository.create(connection.client);
  let statements: string[] = [];

  /** Every statement of the migration, run as the deploy runs them; each is re-runnable. */
  const migrate = async () => {
    // A migration runs outside the tenant guard: the table is platform-wide by design.
    const replay = skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql;
    for (const statement of statements) {
      await connection.client.$executeRawUnsafe(`${replay}${statement}`);
    }
  };

  beforeAll(async () => {
    statements = (await readFile(MIGRATION, "utf8"))
      .split(/;\s*$/m)
      .map((statement) => statement.trim())
      .filter((statement) => statement.replace(/^--.*$/gm, "").trim().length > 0);
    await migrate();
  });

  afterAll(async () => {
    await connection.client.plusAddressDomain.deleteMany({
      where: { domain: { endsWith: `.${namespace}.example` } },
    });
    await connection.client.$disconnect();
  });

  let next = 0;
  describePlusAddressDomainRepositoryContract({
    create: () => repository,
    domain: () => `contract-${(next += 1)}.${namespace}.example`,
  });

  describe("when a removal lands between the agent's insert and anything after it", () => {
    // A trigger on this run's own names deletes each row the moment its insert lands.
    const trigger = `lw_test_remove_raced_${namespace}`;
    // The trigger is DDL on a platform-wide table; no tenant owns it.
    const replay = skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql;

    beforeAll(async () => {
      await connection.client.$executeRawUnsafe(
        `${replay}CREATE OR REPLACE FUNCTION "${trigger}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN DELETE FROM "PlusAddressDomain" WHERE "id" = NEW."id"; RETURN NULL; END $$`,
      );
      await connection.client.$executeRawUnsafe(
        `${replay}CREATE TRIGGER "${trigger}" AFTER INSERT ON "PlusAddressDomain" FOR EACH ROW WHEN (NEW."domain" LIKE 'raced-%.${namespace}.example') EXECUTE FUNCTION "${trigger}"()`,
      );
    });

    afterAll(async () => {
      await connection.client.$executeRawUnsafe(
        `${replay}DROP TRIGGER IF EXISTS "${trigger}" ON "PlusAddressDomain"`,
      );
      await connection.client.$executeRawUnsafe(`${replay}DROP FUNCTION IF EXISTS "${trigger}"()`);
    });

    it("still answers the row its own insert wrote", async () => {
      const name = `raced-${(next += 1)}.${namespace}.example`;

      const written = await repository.createUnlisted({
        rows: [
          {
            id: `plusaddressdomain_raced_${namespace}`,
            domain: name,
            reason: null,
            allowedById: "user_ops",
            via: "agent",
            staffAccessRequestId: "sar_raced",
            createdAt: nowInstant(),
          },
        ],
      });

      expect(written.map(({ domain }) => domain)).toEqual([name]);
      await expect(repository.findAnyOf({ domains: [name] })).resolves.toEqual([]);
    });
  });

  /** @scenario "The migration allowlists langwatch.ai once" */
  it("lists langwatch.ai once as the seed, and a second run leaves one row", async () => {
    const seeded = await repository.findAnyOf({ domains: ["langwatch.ai"] });
    expect(seeded).toMatchObject([{ domain: "langwatch.ai", via: "seed", allowedById: null }]);

    await migrate();

    await expect(repository.findAnyOf({ domains: ["langwatch.ai"] })).resolves.toHaveLength(1);
  });

  /** @scenario "The allowlist read finds a domain by any of its parents" */
  it("finds langwatch.ai among a subdomain's candidates, and none for a look-alike", async () => {
    const found = await repository.findAnyOf({ domains: ["eu.langwatch.ai", "langwatch.ai"] });

    expect(found.map(({ domain }) => domain)).toEqual(["langwatch.ai"]);
    await expect(repository.findAnyOf({ domains: ["notlangwatch.ai"] })).resolves.toEqual([]);
  });
});
