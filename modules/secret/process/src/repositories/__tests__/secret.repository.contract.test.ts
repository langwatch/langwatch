import { randomUUID } from "node:crypto";

import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  PrismaShutdownService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * @vitest-environment node
 * A replaced secret answers alike on memory and Postgres: the creator stays, and the
 * last writer becomes the updater.
 * @see modules/secret/specs/secret.feature
 */
import { SealedUnderAnotherKeyError } from "@langwatch/process-stores";
import { SecretUnreadableError } from "@langwatch/secret-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { fromDate } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import {
  ReversibleTestSecretEncryption,
  teamWithMembers,
} from "../../app/__tests__/secret.fixture.ts";
import { SecretService } from "../../services/secret.service.ts";
import { MemorySecretRepository } from "../memory/memory.secret.repository.ts";
import { PrismaSecretRepository } from "../prisma/prisma.secret.repository.ts";
import type { SecretRepository } from "../secret.repository.ts";

type Actor = { id: string; name: string };

type SecretBackend = {
  repository: SecretRepository;
  /** Makes a project and two named people the secret can be written by. */
  world: () => Promise<{ projectId: string; first: Actor; second: Actor }>;
  /** Seals the row under a key this deployment's cipher refuses. */
  makeUnreadable: (row: { projectId: string; id: string; name: string }) => Promise<void>;
};

function contractCases(backend: () => SecretBackend): void {
  describe("when a second person replaces a secret the first created", () => {
    it("keeps the creator and records the replacer as the updater", async () => {
      const { repository, world } = backend();
      const { projectId, first, second } = await world();
      const created = await repository.create({
        projectId,
        name: "LANGY_KEY",
        value: "vk-first",
        actorId: first.id,
      });

      await repository.update({
        projectId,
        id: created.id,
        value: "vk-second",
        actorId: second.id,
      });
      const found = await repository.findById({ projectId, id: created.id });

      expect(found?.createdBy.name).toBe(first.name);
      expect(found?.updatedBy.name).toBe(second.name);
    });
  });

  describe("when a secret is replaced only if unchanged since it was read", () => {
    async function createdSecret() {
      const { repository, world } = backend();
      const { projectId, first, second } = await world();
      const created = await repository.create({
        projectId,
        name: "LANGY_KEY",
        value: "vk-first",
        actorId: first.id,
      });

      return { repository, projectId, second, created };
    }

    it("writes when the row is untouched, and answers true", async () => {
      const { repository, projectId, second, created } = await createdSecret();

      const won = await repository.updateIfUnchanged({
        projectId,
        id: created.id,
        value: "vk-second",
        actorId: second.id,
        expectedUpdatedAt: fromDate(created.updatedAt),
      });

      expect(won).toBe(true);
      const values = await repository.findAllValues({ projectId });
      expect(values).toEqual([{ name: "LANGY_KEY", readable: true, value: "vk-second" }]);
    });

    it("writes nothing and answers false when the row changed in between", async () => {
      const { repository, projectId, second, created } = await createdSecret();
      await repository.update({
        projectId,
        id: created.id,
        value: "vk-other-writer",
        actorId: second.id,
      });

      const won = await repository.updateIfUnchanged({
        projectId,
        id: created.id,
        value: "vk-second",
        actorId: second.id,
        expectedUpdatedAt: fromDate(created.updatedAt),
      });

      expect(won).toBe(false);
      const values = await repository.findAllValues({ projectId });
      expect(values).toEqual([{ name: "LANGY_KEY", readable: true, value: "vk-other-writer" }]);
    });

    it("loses a second write guarded by the stamp the first write already moved", async () => {
      const { repository, projectId, second, created } = await createdSecret();
      const guarded = (value: string) =>
        repository.updateIfUnchanged({
          projectId,
          id: created.id,
          value,
          actorId: second.id,
          expectedUpdatedAt: fromDate(created.updatedAt),
        });

      await expect(guarded("vk-first")).resolves.toBe(true);
      await expect(guarded("vk-late")).resolves.toBe(false);

      const values = await repository.findAllValues({ projectId });
      expect(values).toEqual([{ name: "LANGY_KEY", readable: true, value: "vk-first" }]);
    });

    it("answers false when the row is gone", async () => {
      const { repository, projectId, second, created } = await createdSecret();
      await repository.delete({ projectId, id: created.id });

      await expect(
        repository.updateIfUnchanged({
          projectId,
          id: created.id,
          value: "vk-second",
          actorId: second.id,
          expectedUpdatedAt: fromDate(created.updatedAt),
        }),
      ).resolves.toBe(false);
    });
  });

  describe("when a secret the cipher refuses is replaced only if unchanged since it was read", () => {
    async function unreadableSecret() {
      const { repository, world, makeUnreadable } = backend();
      const { projectId, first, second } = await world();
      const created = await repository.create({
        projectId,
        name: "LANGY_KEY",
        value: "vk-sealed",
        actorId: first.id,
      });
      await makeUnreadable({ projectId, id: created.id, name: created.name });
      const seen = await repository.findAll({ projectId });

      return { repository, projectId, second, row: seen[0] ?? created };
    }

    it("reads the row as unreadable before it is replaced", async () => {
      const { repository, projectId } = await unreadableSecret();

      await expect(repository.findAllValues({ projectId })).resolves.toEqual([
        expect.objectContaining({ name: "LANGY_KEY", readable: false }),
      ]);
    });

    it("stores the new value over the unreadable row it was read at", async () => {
      const { repository, projectId, second, row } = await unreadableSecret();

      const won = await repository.updateIfUnchanged({
        projectId,
        id: row.id,
        value: "vk-fresh",
        actorId: second.id,
        expectedUpdatedAt: fromDate(row.updatedAt),
      });

      expect(won).toBe(true);
      await expect(repository.findAllValues({ projectId })).resolves.toEqual([
        { name: "LANGY_KEY", readable: true, value: "vk-fresh" },
      ]);
    });

    it("lets exactly one of two concurrent replaces win, and the stored value is the winner's", async () => {
      const { repository, projectId, second, row } = await unreadableSecret();
      const guarded = (value: string) =>
        repository.updateIfUnchanged({
          projectId,
          id: row.id,
          value,
          actorId: second.id,
          expectedUpdatedAt: fromDate(row.updatedAt),
        });

      const outcomes = await Promise.all([guarded("vk-a"), guarded("vk-b")]);

      expect(outcomes.filter(Boolean)).toHaveLength(1);
      const winner = outcomes[0] ? "vk-a" : "vk-b";
      await expect(repository.findAllValues({ projectId })).resolves.toEqual([
        { name: "LANGY_KEY", readable: true, value: winner },
      ]);
    });
  });
}

describe("given the memory secret repository", () => {
  const repository = MemorySecretRepository.create({
    userNames: { "user-a": "user-a", "user-b": "user-b" },
  });
  contractCases(() => ({
    repository,
    makeUnreadable: async ({ projectId, name }) => repository.makeUnreadable({ projectId, name }),
    world: async () => ({
      projectId: `project-${randomUUID().slice(0, 8)}`,
      first: { id: "user-a", name: "user-a" },
      second: { id: "user-b", name: "user-b" },
    }),
  }));
});

/** Refuses the one sealed value the Postgres hook writes, as a cipher does a foreign key's. */
class ForeignKeyTestSecretEncryption extends ReversibleTestSecretEncryption {
  decrypt(value: string): string {
    if (value === SEALED_UNDER_ANOTHER_KEY) throw new SealedUnderAnotherKeyError();
    if (value === NOT_SEALED) throw new Error("malformed value");

    return super.decrypt(value);
  }
}

const SEALED_UNDER_ANOTHER_KEY = "sealed-under-another-key";
const NOT_SEALED = "not-sealed";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// Built only with a test database, so a run without one opens no pool.
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

describe.skipIf(connection === null)("given the Postgres secret repository", () => {
  const prisma = connection?.client as PrismaClient;
  const repository = PrismaSecretRepository.create({
    prisma,
    cipher: new ForeignKeyTestSecretEncryption(),
  });
  const organizationIds: string[] = [];
  const userIds: string[] = [];

  afterAll(async () => {
    await prisma.projectSecret.deleteMany({
      where: { project: { team: { organizationId: { in: organizationIds } } } },
    });
    await prisma.project.deleteMany({
      where: { team: { organizationId: { in: organizationIds } } },
    });
    await prisma.team.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (connection) await PrismaShutdownService.create().shutdown(connection);
  });

  async function actor(): Promise<Actor> {
    const id = `usr-secret-contract-${randomUUID().slice(0, 8)}`.toLowerCase();
    await prisma.user.create({ data: { id, name: id } });
    userIds.push(id);
    return { id, name: id };
  }

  const postgresBackend = (): SecretBackend => ({
    repository,
    makeUnreadable: async ({ id }) => {
      await prisma.projectSecret.update({
        where: { id },
        data: { encryptedValue: SEALED_UNDER_ANOTHER_KEY },
      });
    },
    world: async () => {
      const suffix = randomUUID().slice(0, 8).toLowerCase();
      const organizationId = `org-secret-contract-${suffix}`;
      await prisma.organization.create({
        data: { id: organizationId, name: organizationId, slug: organizationId },
      });
      organizationIds.push(organizationId);
      const team = await prisma.team.create({
        data: { name: "team", slug: `team-${organizationId}`, organizationId },
      });
      const project = await prisma.project.create({
        data: {
          name: "project",
          slug: `project-${organizationId}`,
          apiKey: `sk-lw-${organizationId}`,
          teamId: team.id,
          language: "other",
          framework: "other",
        },
      });
      return { projectId: project.id, first: await actor(), second: await actor() };
    },
  });
  contractCases(postgresBackend);

  it("refuses to replace a value the cipher rejects for a reason other than the key", async () => {
    const { projectId, first } = await postgresBackend().world();
    const created = await repository.create({
      projectId,
      name: "LANGY_KEY",
      value: "vk-first",
      actorId: first.id,
    });
    await prisma.projectSecret.update({
      where: { id: created.id },
      data: { encryptedValue: NOT_SEALED },
    });
    const service = SecretService.create({
      repository,
      reservedNames: ["LANGY_KEY"],
      ...teamWithMembers([]),
    });

    await expect(
      service.replaceReserved({
        projectId,
        name: "LANGY_KEY",
        value: "vk-new",
        replacing: null,
        actorId: first.id,
      }),
    ).rejects.toBeInstanceOf(SecretUnreadableError);

    const row = await prisma.projectSecret.findUnique({ where: { id: created.id } });
    expect(row?.encryptedValue).toBe(NOT_SEALED);
  });

  it("guards the replace the same under a session time zone that is not UTC", async () => {
    const joiner = DB_URL?.includes("?") ? "&" : "?";
    const kolkata = `${DB_URL}${joiner}options=-c%20TimeZone%3DAsia%2FKolkata`;
    const zoned = PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: kolkata, log: ["error"] }));
    try {
      const inZone = PrismaSecretRepository.create({
        prisma: zoned.client as PrismaClient,
        cipher: new ForeignKeyTestSecretEncryption(),
      });
      const sessionZone = await (zoned.client as PrismaClient).$queryRaw<
        { tz: string }[]
      >`SELECT current_setting('TimeZone') AS tz`;
      expect(sessionZone).toEqual([{ tz: "Asia/Kolkata" }]);
      const { projectId, first, second } = await postgresBackend().world();
      const created = await inZone.create({
        projectId,
        name: "LANGY_KEY",
        value: "vk-first",
        actorId: first.id,
      });

      const won = await inZone.updateIfUnchanged({
        projectId,
        id: created.id,
        value: "vk-second",
        actorId: second.id,
        expectedUpdatedAt: fromDate(created.updatedAt),
      });

      expect(won).toBe(true);
      const [row] = await inZone.findAll({ projectId });
      const moved = (row?.updatedAt.getTime() ?? 0) - created.updatedAt.getTime();
      // A time zone shift would move the stamp by hours, not by the length of a write.
      expect(moved).toBeGreaterThan(0);
      expect(moved).toBeLessThan(60_000);
      await expect(
        inZone.updateIfUnchanged({
          projectId,
          id: created.id,
          value: "vk-third",
          actorId: second.id,
          expectedUpdatedAt: fromDate(row?.updatedAt ?? created.updatedAt),
        }),
      ).resolves.toBe(true);
    } finally {
      await PrismaShutdownService.create().shutdown(zoned);
    }
  });
});
