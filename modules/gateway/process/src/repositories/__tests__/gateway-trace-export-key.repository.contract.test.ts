import { randomUUID } from "node:crypto";

import type { ApiKeyApi, CreateApiKeyInput } from "@langwatch/api-key-contract";
import type * as Observability from "@langwatch/observability";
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
 * A trace-export key whose token this deployment cannot open answers alike on memory and Postgres:
 * its id stays readable, the guarded replace lets exactly one writer win, and two concurrent
 * `tokenFor` calls over it leave one live key.
 * @see specs/ai-gateway/governance/vk-config-bundle.feature
 */
import { SealedUnderAnotherKeyError } from "@langwatch/process-stores";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, describe, expect, it, vi } from "vitest";

import { GatewayTraceExportKeyService } from "../../services/gateway-trace-export-key.service.ts";
import type { GatewayTraceExportKeyRepository } from "../gateway-trace-export-key.repository.ts";
import { MemoryGatewayTraceExportKeyRepository } from "../memory/memory.gateway-trace-export-key.repository.ts";
import { PrismaGatewayTraceExportKeyRepository } from "../prisma/prisma.gateway-trace-export-key.repository.ts";

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof Observability>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

type TraceExportBackend = {
  repository: GatewayTraceExportKeyRepository;
  /** Makes a project and the organization it belongs to. */
  world: () => Promise<{ projectId: string; organizationId: string }>;
  /** Seals the project's stored token under a key this deployment's cipher refuses. */
  makeUnreadable: (input: { projectId: string }) => Promise<void>;
};

const OLD_KEY = { apiKeyId: "key-old", token: "sk-lw-old" };

function contractCases(backend: () => TraceExportBackend): void {
  async function unreadableKey() {
    const { repository, world, makeUnreadable } = backend();
    const { projectId, organizationId } = await world();
    await repository.saveFirst({ projectId, ...OLD_KEY });
    await makeUnreadable({ projectId });

    return { repository, projectId, organizationId };
  }

  describe("when the stored token cannot be opened", () => {
    it("reads the key as unreadable while its apiKeyId stays readable", async () => {
      const { repository, projectId } = await unreadableKey();

      await expect(repository.findForProject(projectId)).resolves.toEqual([
        { projectId, apiKeyId: OLD_KEY.apiKeyId, unreadable: true, reason: expect.any(String) },
      ]);
    });

    it("lists the key ids without opening the token", async () => {
      const { repository, projectId } = await unreadableKey();

      await expect(repository.findApiKeyIds(projectId)).resolves.toEqual([OLD_KEY.apiKeyId]);
    });

    it("stores the new key when the guard names the old apiKeyId", async () => {
      const { repository, projectId } = await unreadableKey();
      const key = { projectId, apiKeyId: "key-new", token: "sk-lw-new" };

      await expect(
        repository.replaceIfUnchanged({ key, replacingApiKeyId: OLD_KEY.apiKeyId }),
      ).resolves.toBe(true);

      await expect(repository.findForProject(projectId)).resolves.toEqual([key]);
    });

    it("stores nothing when the row no longer holds the apiKeyId the guard names", async () => {
      const { repository, projectId } = await unreadableKey();

      await expect(
        repository.replaceIfUnchanged({
          key: { projectId, apiKeyId: "key-new", token: "sk-lw-new" },
          replacingApiKeyId: "key-someone-else",
        }),
      ).resolves.toBe(false);

      await expect(repository.findApiKeyIds(projectId)).resolves.toEqual([OLD_KEY.apiKeyId]);
    });

    it("lets exactly one of two concurrent guarded replaces win", async () => {
      const { repository, projectId } = await unreadableKey();
      const replace = (name: string) =>
        repository.replaceIfUnchanged({
          key: { projectId, apiKeyId: `key-${name}`, token: `sk-lw-${name}` },
          replacingApiKeyId: OLD_KEY.apiKeyId,
        });

      const outcomes = await Promise.all([replace("a"), replace("b")]);

      expect(outcomes.filter(Boolean)).toHaveLength(1);
      const winner = outcomes[0] ? "a" : "b";
      await expect(repository.findForProject(projectId)).resolves.toEqual([
        { projectId, apiKeyId: `key-${winner}`, token: `sk-lw-${winner}` },
      ]);
    });
  });

  describe("when two export-token reads meet a token that cannot be opened", () => {
    /** The only keys the service may retire: the row's old one, or one this call just minted. */
    function recordingApiKeys() {
      const minted: string[] = [];
      const revoked: { apiKeyId: string; organizationId: string }[] = [];
      // Only the id and token are read, as in the service unit test's fake.
      const create = vi.fn();
      create.mockImplementation(async (_input: CreateApiKeyInput) => {
        const n = minted.length + 1;
        minted.push(`key-new-${n}`);
        return { token: `sk-lw-new-${n}`, apiKey: { id: `key-new-${n}` } };
      });
      const apiKeys = createApiFixture<ApiKeyApi>({
        create,
        revokeSystemManagedKey: async ({ apiKeyId, organizationId }) => {
          revoked.push({ apiKeyId, organizationId });
          return true;
        },
      });

      return { apiKeys, minted, revoked };
    }

    it("leaves one live key, revokes the loser's own and the old one once, and answers alike", async () => {
      const { repository, projectId, organizationId } = await unreadableKey();
      const { apiKeys, minted, revoked } = recordingApiKeys();
      const service = GatewayTraceExportKeyService.create({ repository, apiKeys });

      const answers = await Promise.all([
        service.tokenFor({ organizationId, projectId }),
        service.tokenFor({ organizationId, projectId }),
      ]);

      expect(answers[0]).toBe(answers[1]);
      // The second read mints only when it starts before the first one's replace lands.
      expect(minted.length).toBeGreaterThanOrEqual(1);
      expect(minted.length).toBeLessThanOrEqual(2);
      const revokedIds = revoked.map(({ apiKeyId }) => apiKeyId);
      expect(revokedIds.filter((id) => id === OLD_KEY.apiKeyId)).toHaveLength(1);
      expect(revoked.every((call) => call.organizationId === organizationId)).toBe(true);
      expect(revokedIds.every((id) => id === OLD_KEY.apiKeyId || minted.includes(id))).toBe(true);
      const live = minted.filter((id) => !revokedIds.includes(id));
      expect(live).toHaveLength(1);
      await expect(repository.findForProject(projectId)).resolves.toEqual([
        { projectId, apiKeyId: live[0], token: answers[0] },
      ]);
    });
  });
}

describe("given the memory trace-export key repository", () => {
  const repository = MemoryGatewayTraceExportKeyRepository.create();
  contractCases(() => ({
    repository,
    world: async () => ({
      projectId: `project-${randomUUID().slice(0, 8)}`,
      organizationId: "org-1",
    }),
    makeUnreadable: async ({ projectId }) => repository.makeUnreadable(projectId),
  }));
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

/** Refuses the one sealed value the Postgres hook writes, as a cipher does a foreign key's. */
const SEALED_UNDER_ANOTHER_KEY = "sealed-under-another-key";
const NOT_SEALED = "not-sealed";
const refusingCipher = {
  encrypt: (plaintext: string) => `encrypted(${plaintext})`,
  decrypt: (ciphertext: string) => {
    if (ciphertext === SEALED_UNDER_ANOTHER_KEY) throw new SealedUnderAnotherKeyError();
    if (ciphertext === NOT_SEALED) throw new Error("malformed value");

    return ciphertext.replace(/^encrypted\((.*)\)$/, "$1");
  },
};

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
// Built only with a test database, so a run without one opens no pool.
const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createTestLogger().logger,
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

describe.skipIf(connection === null)("given the Postgres trace-export key repository", () => {
  const prisma = connection?.client as PrismaClient;
  const repository = PrismaGatewayTraceExportKeyRepository.create({
    prisma,
    cipher: refusingCipher,
  });
  const organizationIds: string[] = [];
  const projectIds: string[] = [];

  afterAll(async () => {
    await prisma.gatewayTraceExportKey.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.project.deleteMany({
      where: { team: { organizationId: { in: organizationIds } } },
    });
    await prisma.team.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    if (connection) await PrismaShutdownService.create().shutdown(connection);
  });

  const postgresBackend = (): TraceExportBackend => ({
    repository,
    makeUnreadable: async ({ projectId }) => {
      await prisma.gatewayTraceExportKey.update({
        where: { projectId },
        data: { encryptedToken: SEALED_UNDER_ANOTHER_KEY },
      });
    },
    world: async () => {
      const suffix = randomUUID().slice(0, 8).toLowerCase();
      const organizationId = `org-trace-export-${suffix}`;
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
      projectIds.push(project.id);

      return { projectId: project.id, organizationId };
    },
  });
  contractCases(postgresBackend);

  it("does not read a malformed token as unreadable, so nothing is replaced", async () => {
    const { projectId } = await postgresBackend().world();
    await repository.saveFirst({ projectId, ...OLD_KEY });
    await prisma.gatewayTraceExportKey.update({
      where: { projectId },
      data: { encryptedToken: NOT_SEALED },
    });

    await expect(repository.findForProject(projectId)).rejects.toThrow("malformed value");
  });
});
