/**
 * @vitest-environment node
 * A legacy project key is found by its SHA-256 digest, and every write keeps the digest in step,
 * alike on memory and Postgres. An older release's rotation is simulated by a direct column write.
 * @see modules/project/specs/legacy-key-hash-lookup.feature
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createTestLogger } from "@langwatch/test-harness";
import { fromDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { legacyKeyHash, REVOKED_LEGACY_KEY_PREFIX } from "../../rules/legacy-project-key.rules.ts";
import { MemoryProjectDatabase } from "../memory/memory.project.database.ts";
import { MemoryProjectRepository } from "../memory/memory.project.repository.ts";
import { PrismaProjectRepository } from "../prisma/prisma.project.repository.ts";
import type { ProjectRepository } from "../project.repository.ts";

type HashBackend = {
  repository: Pick<
    ProjectRepository,
    "findIdByLegacyApiKey" | "rotateLegacyApiKey" | "create" | "storeLegacyKeyHash"
  >;
  teamId: () => Promise<string>;
  /** Makes a project holding `apiKey` and no digest, as an older release writes it. */
  holdingWithoutHash: (apiKey: string) => Promise<string>;
  hashOf: (projectId: string) => Promise<string | null>;
  /** What an older release's rotation does: the key column only. */
  writeKeyOnly: (projectId: string, apiKey: string) => Promise<void>;
  archive: (projectId: string) => Promise<void>;
  remember: (projectId: string) => void;
};

function contractCases(backend: () => HashBackend): void {
  const ns = nanoid(10);
  const key = (name: string) => `sk-lw-${name}-${ns}`;

  describe("when the digest of a key is stored", () => {
    /** @scenario "A key with its digest stored is found by the digest" */
    it("answers its project", async () => {
      const { repository, holdingWithoutHash, hashOf } = backend();
      const projectId = await holdingWithoutHash(key("stored"));
      await repository.storeLegacyKeyHash({ projectId, apiKey: key("stored") });
      expect(await hashOf(projectId)).toBe(legacyKeyHash(key("stored")));

      expect(await repository.findIdByLegacyApiKey({ token: key("stored") })).toBe(projectId);
    });
  });

  describe("when a key was written before digests existed", () => {
    /** @scenario "A key written before digests existed is found and gets its digest" */
    it("answers its project and stores the digest", async () => {
      const { repository, holdingWithoutHash, hashOf } = backend();
      const projectId = await holdingWithoutHash(key("old"));
      expect(await hashOf(projectId)).toBeNull();

      expect(await repository.findIdByLegacyApiKey({ token: key("old") })).toBe(projectId);
      expect(await hashOf(projectId)).toBe(legacyKeyHash(key("old")));
    });
  });

  describe("when nobody holds the key", () => {
    /** @scenario "A key nobody holds answers nothing" */
    it("answers no project", async () => {
      const { repository } = backend();
      expect(await repository.findIdByLegacyApiKey({ token: key("unknown") })).toBeNull();
    });
  });

  describe("when the project holding the key is archived", () => {
    /** @scenario "An archived project's key answers nothing" */
    it("answers no project", async () => {
      const { repository, holdingWithoutHash, archive } = backend();
      const projectId = await holdingWithoutHash(key("archived"));
      await repository.storeLegacyKeyHash({ projectId, apiKey: key("archived") });
      await archive(projectId);

      expect(await repository.findIdByLegacyApiKey({ token: key("archived") })).toBeNull();
    });
  });

  describe("when an older release rotated the key and left the digest behind", () => {
    /** @scenario "A digest an older release left behind after rotating the key is refused and cleared" */
    it("refuses the old key, clears its digest and finds the new key", async () => {
      const { repository, holdingWithoutHash, hashOf, writeKeyOnly } = backend();
      const projectId = await holdingWithoutHash(key("before"));
      await repository.storeLegacyKeyHash({ projectId, apiKey: key("before") });
      await writeKeyOnly(projectId, key("after"));

      expect(await repository.findIdByLegacyApiKey({ token: key("before") })).toBeNull();
      expect(await hashOf(projectId)).not.toBe(legacyKeyHash(key("before")));
      expect(await repository.findIdByLegacyApiKey({ token: key("after") })).toBe(projectId);
    });
  });

  describe("when the key is revoked", () => {
    /** @scenario "Revoking a key clears its digest" */
    it("holds no digest and the old key answers nothing", async () => {
      const { repository, holdingWithoutHash, hashOf } = backend();
      const projectId = await holdingWithoutHash(key("revoked"));
      await repository.storeLegacyKeyHash({ projectId, apiKey: key("revoked") });

      const rotated = await repository.rotateLegacyApiKey({
        projectId,
        token: `${REVOKED_LEGACY_KEY_PREFIX}${nanoid()}`,
      });

      expect(rotated).toBe(true);
      expect(await hashOf(projectId)).toBeNull();
      expect(await repository.findIdByLegacyApiKey({ token: key("revoked") })).toBeNull();
    });

    /** @scenario "Revoking a key clears its digest" */
    it("stores no digest when the revoked value itself is looked up", async () => {
      const { repository, holdingWithoutHash, hashOf } = backend();
      const revoked = `${REVOKED_LEGACY_KEY_PREFIX}${nanoid()}`;
      const projectId = await holdingWithoutHash(revoked);

      await repository.findIdByLegacyApiKey({ token: revoked });

      expect(await hashOf(projectId)).toBeNull();
    });
  });

  describe("when a project is created", () => {
    const created = async (apiKey: string) => {
      const { repository, teamId, remember } = backend();
      const id = `project_${nanoid(8)}`;
      const slug = `slug-${nanoid(8)}`.toLowerCase();
      const project = await repository.create({
        id,
        name: slug,
        slug,
        apiKey,
        teamId: await teamId(),
        language: "python",
        framework: "openai",
      });
      remember(project.id);
      return project.id;
    };

    /** @scenario "A new project stores no digest for its key that never authenticates" */
    it("stores no digest for a key that never authenticates", async () => {
      const projectId = await created(`${REVOKED_LEGACY_KEY_PREFIX}${nanoid()}`);
      expect(await backend().hashOf(projectId)).toBeNull();
    });

    /** @scenario "A project created with a live legacy key stores its digest" */
    it("stores the digest of a live key", async () => {
      const projectId = await created(key("created"));
      expect(await backend().hashOf(projectId)).toBe(legacyKeyHash(key("created")));
    });
  });
}

const ORGANIZATION_ID = "organization_1";
const TEAM_ID = "team_1";

function memoryBackend(): HashBackend {
  const database = MemoryProjectDatabase.create();
  database.putOrganization({
    id: ORGANIZATION_ID,
    name: "Acme",
    presenceEnabled: true,
    traceSharingEnabled: true,
    adminUserIds: [],
    onboardingVariant: null,
    createdAt: fromDate(new Date("2026-01-01T00:00:00.000Z")),
  });
  database.putTeam({
    id: TEAM_ID,
    name: "Core",
    slug: "core",
    organizationId: ORGANIZATION_ID,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    departmentId: null,
  });
  const repository = MemoryProjectRepository.create({ memory: database });
  return {
    repository,
    teamId: async () => TEAM_ID,
    holdingWithoutHash: async (apiKey) => {
      const id = `project_${nanoid(6)}`;
      await repository.create({
        id,
        slug: id,
        name: id,
        teamId: TEAM_ID,
        apiKey,
        language: "python",
        framework: "openai",
      });
      database.putLegacyKeyHash(id, null);
      return id;
    },
    hashOf: async (projectId) => database.findLegacyKeyHash(projectId) ?? null,
    writeKeyOnly: async (projectId, apiKey) => {
      const project = database.findProject(projectId);
      if (project) database.putProject({ ...project, apiKey });
    },
    archive: async (projectId) => {
      const project = database.findProject(projectId);
      if (project) database.putProject({ ...project, archivedAt: new Date() });
    },
    remember: () => undefined,
  };
}

describe("given the memory project repository", () => {
  const backend = memoryBackend();
  contractCases(() => backend);
});

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// Built only with a test database, so a run without one opens no pool.
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

describe.skipIf(connection === null)("given the Postgres project repository", () => {
  const ns = `project-key-hash-${nanoid(8)}`.toLowerCase();
  const prisma = connection?.client as PrismaClient;
  const repository = PrismaProjectRepository.create({ prisma });
  const made = { organization: "", team: "", projects: [] as string[] };

  const teamId = async () => {
    if (made.team) return made.team;
    const organization = await prisma.organization.create({
      data: { name: `Org ${ns}`, slug: `org-${ns}` },
    });
    made.organization = organization.id;
    const team = await prisma.team.create({
      data: { name: `Team ${ns}`, slug: `team-${ns}`, organizationId: organization.id },
    });
    made.team = team.id;
    return team.id;
  };

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { id: { in: made.projects } } });
    await prisma.team.deleteMany({ where: { id: made.team } });
    await prisma.organization.deleteMany({ where: { id: made.organization } });
    if (connection) await PrismaShutdownService.create().shutdown(connection);
  });

  contractCases(() => ({
    repository,
    teamId,
    holdingWithoutHash: async (apiKey) => {
      const slug = `app-${nanoid(8)}`.toLowerCase();
      const project = await prisma.project.create({
        data: {
          teamId: await teamId(),
          language: "python",
          framework: "openai",
          name: slug,
          slug,
          apiKey,
        },
      });
      made.projects.push(project.id);
      return project.id;
    },
    hashOf: async (projectId) =>
      (
        await prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: { apiKeyHash: true },
        })
      ).apiKeyHash,
    writeKeyOnly: async (projectId, apiKey) => {
      await prisma.project.update({ where: { id: projectId }, data: { apiKey } });
    },
    archive: async (projectId) => {
      await prisma.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    },
    remember: (projectId) => {
      made.projects.push(projectId);
    },
  }));
});
