import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * @vitest-environment node
 * Contract test run against both memory and Postgres backends; isolation is
 * per-organization. See {@link specs/data-retention-service.feature}
 */
import type {
  RetentionCategory,
  RetentionPolicy,
  ScopeAssignment,
} from "@langwatch/data-retention-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaTenancyGuardService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type {
  DataRetentionRepository,
  SeenRetentionSetting,
} from "../data-retention.repository.ts";
import { MemoryDataRetentionRepository } from "../memory/memory.data-retention.repository.ts";
import { PrismaDataRetentionRepository } from "../prisma/prisma.data-retention.repository.ts";

/**
 * One backend under test. The namespace keeps a run's rows apart in a shared
 * database: the stored unique key is (scopeType, scopeId, category) across
 * organizations, so a fixed scope id would collide with existing rows.
 */
type Backend = Readonly<{ repository: () => DataRetentionRepository; namespace: () => string }>;

function contractCases(backend: Backend): void {
  const acme = () => `org_acme_${backend.namespace()}`;
  const other = () => `org_other_${backend.namespace()}`;
  const team = (): ScopeAssignment => ({
    scopeType: "TEAM",
    scopeId: `team_${backend.namespace()}`,
  });
  const project = (): ScopeAssignment => ({
    scopeType: "PROJECT",
    scopeId: `project_${backend.namespace()}`,
  });

  describe("when the organization has written no policy", () => {
    /** @scenario "The memory and Postgres data retention repositories answer alike" */
    it("answers a scope chain with no rows", async () => {
      const repository = backend.repository();

      await expect(
        repository.findForProjectChain({ organizationId: acme(), scopes: [project()] }),
      ).resolves.toEqual([]);
    });

    it("lists nothing for the organization", async () => {
      const repository = backend.repository();

      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual(
        [],
      );
    });

    it("deletes a policy nobody wrote without complaint", async () => {
      const repository = backend.repository();

      await expect(
        repository.deleteForScope({ scope: team(), category: "traces" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when a policy is written for a scope", () => {
    it("reads the policy back on the scope's chain", async () => {
      const repository = backend.repository();

      await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });

      await expect(
        repository.findForProjectChain({ organizationId: acme(), scopes: [team(), project()] }),
      ).resolves.toEqual([{ ...team(), category: "traces", retentionDays: 35 }]);
    });

    it("lists the policy with the organization that wrote it", async () => {
      const repository = backend.repository();

      const written = await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });

      expect(written).toMatchObject({
        organizationId: acme(),
        ...team(),
        retentionDays: 35,
      });
      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual([
        written,
      ]);
    });

    it("creates a policy only where the scope has none for the category", async () => {
      const repository = backend.repository();
      const rule = { organizationId: acme(), scope: team(), category: "traces" as const };

      const created = await repository.createIfAbsentForScope({ ...rule, retentionDays: 63 });
      const kept = await repository.createIfAbsentForScope({ ...rule, retentionDays: 91 });

      expect(created.retentionDays).toBe(63);
      expect(kept).toEqual(created);
      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual([
        created,
      ]);
    });

    /** @scenario "A raise applies only to the setting it was decided on" */
    it("replaces a policy only while it is the one that was read", async () => {
      const repository = backend.repository();
      const scope = team();
      const rule = { organizationId: acme(), scope, category: "traces" as const };
      const raise = (seen: RetentionPolicy | undefined, organizationId = acme()) =>
        repository.saveWhereUnchanged({
          organizationId,
          scope,
          retentionDays: 91,
          settings: [seen ? { category: "traces", seen } : { category: "traces" }],
        });
      const first = await repository.createIfAbsentForScope({ ...rule, retentionDays: 49 });

      await sleep(5);
      const savedAgain = await repository.upsertForScope({ ...rule, retentionDays: 49 });
      await expect(raise(first)).resolves.toEqual([]);
      await expect(raise({ ...savedAgain, retentionDays: 35 })).resolves.toEqual([]);
      await expect(raise(savedAgain, other())).resolves.toEqual([]);
      await expect(raise(undefined)).resolves.toEqual([]);
      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual([
        savedAgain,
      ]);

      await sleep(5);
      await expect(raise(savedAgain)).resolves.toEqual(["traces"]);
      const [raised] = await repository.findAllInOrganization({ organizationId: acme() });
      expect(raised).toMatchObject({ id: first.id, createdAt: first.createdAt, retentionDays: 91 });
      expect(raised!.updatedAt.getTime()).toBeGreaterThan(savedAgain.updatedAt.getTime());
      expect(Math.abs(raised!.updatedAt.getTime() - nowInstant().epochMilliseconds)).toBeLessThan(
        60_000,
      );

      await repository.deleteForScope({ scope, category: "traces" });
      await expect(raise(raised!)).resolves.toEqual([]);
      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual(
        [],
      );
    });

    /** @scenario "Every category is saved together" */
    it("saves the unchanged categories together, and none when one of them fails", async () => {
      const repository = backend.repository();
      const scope = team();
      const rule = { organizationId: acme(), scope, retentionDays: 49 };
      const traces = await repository.upsertForScope({ ...rule, category: "traces" });
      const scenarios = await repository.upsertForScope({ ...rule, category: "scenarios" });
      const raise = (settings: readonly SeenRetentionSetting[]) =>
        repository.saveWhereUnchanged({ ...rule, retentionDays: 91, settings });
      const daysOf = async () =>
        Object.fromEntries(
          (await repository.findAllInOrganization({ organizationId: acme() })).map((row) => [
            row.category,
            row.retentionDays,
          ]),
        );

      // Neither backend can store this category, so the third save fails after two that held.
      const unstorable = "traces\u0000" as RetentionCategory;
      await expect(
        raise([
          { category: "traces", seen: traces },
          { category: "experiments" },
          { category: unstorable },
        ]),
      ).rejects.toBeInstanceOf(Error);
      await expect(daysOf()).resolves.toEqual({ traces: 49, scenarios: 49 });

      await sleep(5);
      await repository.upsertForScope({ ...rule, category: "scenarios", retentionDays: 35 });
      await expect(
        raise([
          { category: "traces", seen: traces },
          { category: "scenarios", seen: scenarios },
          { category: "experiments" },
        ]),
      ).resolves.toEqual(["traces", "experiments"]);
      await expect(daysOf()).resolves.toEqual({ traces: 91, scenarios: 35, experiments: 91 });
    });

    it("rewrites the same policy rather than adding a second one", async () => {
      const repository = backend.repository();

      const first = await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });
      const second = await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 63,
      });

      expect(second.id).toBe(first.id);
      expect(second.retentionDays).toBe(63);
      await expect(
        repository.findAllInOrganization({ organizationId: acme() }),
      ).resolves.toHaveLength(1);
    });

    it("keeps one scope's categories apart from each other", async () => {
      const repository = backend.repository();

      await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });
      await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "scenarios",
        retentionDays: 63,
      });

      const listed = await repository.findAllInOrganization({ organizationId: acme() });

      expect(listed).toHaveLength(2);
      expect(listed.map((row) => row.category).toSorted()).toEqual(["scenarios", "traces"]);
    });

    it("removes only the category it was asked to remove", async () => {
      const repository = backend.repository();

      await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });
      await repository.upsertForScope({
        organizationId: acme(),
        scope: team(),
        category: "scenarios",
        retentionDays: 63,
      });

      await repository.deleteForScope({ scope: team(), category: "traces" });

      const listed = await repository.findAllInOrganization({ organizationId: acme() });

      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ category: "scenarios" });
    });
  });

  describe("when another organization holds a policy on a scope of its own", () => {
    it("never answers a chain with the other organization's policy", async () => {
      const repository = backend.repository();

      await repository.upsertForScope({
        organizationId: other(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });

      await expect(
        repository.findForProjectChain({ organizationId: acme(), scopes: [team()] }),
      ).resolves.toEqual([]);
    });

    it("never lists the other organization's policy", async () => {
      const repository = backend.repository();

      await repository.upsertForScope({
        organizationId: other(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });

      await expect(repository.findAllInOrganization({ organizationId: acme() })).resolves.toEqual(
        [],
      );
    });

    /** @scenario "The memory and Postgres data retention repositories answer alike" */
    it("lists the named organizations' policies in one read, and only theirs", async () => {
      const repository = backend.repository();
      await repository.upsertForScope({
        organizationId: other(),
        scope: team(),
        category: "traces",
        retentionDays: 35,
      });

      const named = await repository.findAllInOrganizations({ organizationIds: [other()] });
      const unnamed = await repository.findAllInOrganizations({ organizationIds: [acme()] });

      expect(named).toEqual([expect.objectContaining({ organizationId: other(), ...team() })]);
      expect(unnamed).toEqual([]);
    });

    it("names each organization holding a rule once, for the daily storage report", async () => {
      const repository = backend.repository();
      for (const category of ["traces", "scenarios"] as const) {
        await repository.upsertForScope({
          organizationId: other(),
          scope: team(),
          category,
          retentionDays: 182,
        });
      }

      const ids = await repository.findOrganizationIdsWithRules();

      expect(ids.filter((id) => id === other())).toEqual([other()]);
      expect(ids).not.toContain(acme());
    });
  });
}

describe("given the memory data retention repository", () => {
  let repository: DataRetentionRepository;

  beforeEach(() => {
    repository = MemoryDataRetentionRepository.create();
  });

  contractCases({ repository: () => repository, namespace: () => "memory" });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("data-retention-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres data retention repository", () => {
  const namespace = randomUUID();
  const clean = () =>
    cleanupTestRows(database(), [
      [
        "retentionPolicy",
        { organizationId: { in: [`org_acme_${namespace}`, `org_other_${namespace}`] } },
      ],
    ]);

  beforeEach(clean);
  afterAll(clean);

  contractCases({
    repository: () => PrismaDataRetentionRepository.create({ prisma: database() }),
    namespace: () => namespace,
  });

  describe("when the production tenancy guard sits in front of the database", () => {
    const guarded = databaseUrl
      ? PrismaConnectionService.create({
          guard: PrismaTenancyGuardService.create(),
          logger: createLogger("data-retention-guarded-test"),
        }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
      : null;

    afterAll(async () => {
      await guarded?.client.$disconnect();
    });

    it("names the organizations holding a rule without a tenant refusal", async () => {
      const organizationId = `org_other_${namespace}`;
      await PrismaDataRetentionRepository.create({ prisma: database() }).upsertForScope({
        organizationId,
        scope: { scopeType: "TEAM", scopeId: `team_${namespace}` },
        category: "traces",
        retentionDays: 182,
      });
      if (!guarded) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

      const ids = await PrismaDataRetentionRepository.create({
        prisma: guarded.client,
      }).findOrganizationIdsWithRules();

      expect(ids).toContain(organizationId);
    });

    it("refuses the same enumeration written as an unscoped Prisma read", async () => {
      if (!guarded) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

      await expect(
        guarded.client.retentionPolicy.findMany({
          distinct: ["organizationId"],
          select: { organizationId: true },
        }),
      ).rejects.toThrow(/findMany action on the RetentionPolicy model/);
    });
  });
});
