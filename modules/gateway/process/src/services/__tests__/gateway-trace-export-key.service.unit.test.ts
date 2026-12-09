import {
  type ApiKeyApi,
  type CreateApiKeyInput,
  TRACE_EXPORT_API_KEY_NAME,
} from "@langwatch/api-key-contract";
import { GatewayTraceExportKeyUnreadableError } from "@langwatch/gateway-contract";
import { createTestLogger } from "@langwatch/test-harness";
/**
 * The key a gateway trace project's spans are exported with.
 * Spec: specs/ai-gateway/governance/vk-config-bundle.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { describe, expect, it, vi } from "vitest";

import type { GatewayTraceExportKeyRepository } from "../../repositories/gateway-trace-export-key.repository.ts";
import { MemoryGatewayTraceExportKeyRepository } from "../../repositories/memory/memory.gateway-trace-export-key.repository.ts";
import { PrismaGatewayTraceExportKeyRepository } from "../../repositories/prisma/prisma.gateway-trace-export-key.repository.ts";
import { GatewayTraceExportKeyService } from "../gateway-trace-export-key.service.ts";

function harness({
  revokeFails = false,
  revokeRefused = false,
  stored,
}: {
  stored?: GatewayTraceExportKeyRepository;
  revokeFails?: boolean;
  revokeRefused?: boolean;
} = {}) {
  const minted: CreateApiKeyInput[] = [];
  const revoked: string[] = [];
  const create = vi.fn();
  create.mockImplementation(async (input: CreateApiKeyInput) => {
    minted.push(input);
    return { token: `sk-lw-key-${minted.length}`, apiKey: { id: `key-${minted.length}` } };
  });
  const apiKeys = createApiFixture<ApiKeyApi>({
    create,
    revokeSystemManagedKey: async ({ apiKeyId }) => {
      revoked.push(apiKeyId);
      if (revokeFails) throw new Error("api keys unavailable");
      return !revokeRefused;
    },
  });
  const repository = MemoryGatewayTraceExportKeyRepository.create();
  const { logger, lines } = createTestLogger();
  const service = GatewayTraceExportKeyService.create({
    repository: stored ?? repository,
    apiKeys,
    logger,
  });
  return { minted, revoked, repository, service, lines };
}

const project = { organizationId: "org-1", projectId: "proj-1" };

describe("the gateway trace export key", () => {
  /**
   * @scenario "The bundle exports spans with a trace-export key, never the project key"
   * @scenario "No internal caller reads the legacy key"
   */
  it("is an ownerless, hidden key holding only traces:create on its project", async () => {
    const { minted, service } = harness();

    expect(await service.tokenFor(project)).toBe("sk-lw-key-1");

    expect(minted).toEqual([
      expect.objectContaining({
        name: TRACE_EXPORT_API_KEY_NAME,
        isSystemManaged: true,
        userId: null,
        permissionMode: "restricted",
        permissions: ["traces:create"],
        bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: "proj-1" }],
      }),
    ]);
    expect(minted[0]?.expiresAt).toBeUndefined();
  });

  /** @scenario "The bundle exports spans with a trace-export key, never the project key" */
  it("is minted once and stored with its token", async () => {
    const { minted, repository, service } = harness();

    await service.tokenFor(project);
    expect(await service.tokenFor(project)).toBe("sk-lw-key-1");

    expect(minted).toHaveLength(1);
    expect(await repository.findForProject("proj-1")).toEqual([
      { projectId: "proj-1", apiKeyId: "key-1", token: "sk-lw-key-1" },
    ]);
  });

  /** @scenario "The trace-export key moves the bundle's version token" */
  it("names its id for the bundle's version token once minted", async () => {
    const { service } = harness();
    expect(await service.findKeyIds("proj-1")).toEqual([]);

    await service.tokenFor(project);

    expect(await service.findKeyIds("proj-1")).toEqual(["key-1"]);
  });

  it("keeps the first stored key when two mints race, and revokes the loser's own", async () => {
    const { minted, revoked, repository, service } = harness();

    const answers = await Promise.all([service.tokenFor(project), service.tokenFor(project)]);

    expect(answers[0]).toBe(answers[1]);
    expect(minted).toHaveLength(2);
    expect(revoked).toHaveLength(1);
    const [stored] = await repository.findForProject("proj-1");
    expect(stored).toMatchObject({ token: answers[0] });
    expect(revoked).not.toContain(stored?.apiKeyId);
  });

  it("revokes the key it minted and rethrows when the first store throws", async () => {
    const { revoked, repository, service } = harness();
    repository.failNextWrite({ method: "saveFirst" });

    await expect(service.tokenFor(project)).rejects.toThrow("database unavailable");

    expect(revoked).toEqual(["key-1"]);
  });

  it("neither mints nor revokes when the cipher refuses for a reason other than the key", async () => {
    const database = prismaDouble({
      gatewayTraceExportKey: {
        findMany: () =>
          Promise.resolve([{ projectId: "proj-1", apiKeyId: "key-old", encryptedToken: "x" }]),
      },
    });
    const refusing = {
      encrypt: (plaintext: string) => plaintext,
      decrypt: () => {
        throw new Error("malformed iv");
      },
    };
    const { minted, revoked, service } = harness({
      stored: PrismaGatewayTraceExportKeyRepository.create({ prisma: database, cipher: refusing }),
    });

    await expect(service.tokenFor(project)).rejects.toThrow("malformed iv");

    expect(minted).toHaveLength(0);
    expect(revoked).toEqual([]);
  });

  it("keeps the minted key when the write committed and then threw", async () => {
    const { minted, revoked, repository, service } = harness();
    repository.failNextWrite({ method: "saveFirst", commitFirst: true });

    expect(await service.tokenFor(project)).toBe("sk-lw-key-1");
    expect(revoked).toEqual([]);

    expect(await service.tokenFor(project)).toBe("sk-lw-key-1");
    expect(minted).toHaveLength(1);
  });

  it("leaves the key live and rethrows the write error when the ids re-read also throws", async () => {
    const { revoked, repository, service, lines } = harness();
    repository.failNextWrite({ method: "saveFirst" });
    repository.failIdReads();

    await expect(service.tokenFor(project)).rejects.toThrow("database unavailable");

    expect(revoked).toEqual([]);
    expect(lines.findLine("warn", "Could not tell whether")).toMatchObject({
      projectId: "proj-1",
      apiKeyId: "key-1",
    });
  });

  it("replaces a row another pod kept when that row cannot be opened", async () => {
    const { revoked, repository, service } = harness();
    await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-old", token: "sk-lw-old" });
    repository.makeUnreadable("proj-1");
    repository.hideNextRead();

    expect(await service.tokenFor(project)).toBe("sk-lw-key-2");

    expect(revoked).toEqual(["key-1", "key-old"]);
  });

  describe("when the stored token cannot be opened under this deployment's key", () => {
    async function sealedHarness(options?: { revokeFails?: boolean; revokeRefused?: boolean }) {
      const fixture = harness(options);
      await fixture.service.tokenFor(project);
      fixture.repository.makeUnreadable("proj-1");
      fixture.lines.length = 0;

      return fixture;
    }

    /** @scenario "The trace-export key is replaced when its token cannot be opened" */
    it("mints a replacement, revokes the old key and warns with the project only", async () => {
      const { minted, revoked, repository, service, lines } = await sealedHarness();

      expect(await service.tokenFor(project)).toBe("sk-lw-key-2");

      expect(minted).toHaveLength(2);
      expect(revoked).toEqual(["key-1"]);
      expect(await repository.findForProject("proj-1")).toEqual([
        { projectId: "proj-1", apiKeyId: "key-2", token: "sk-lw-key-2" },
      ]);
      const line = lines.findLine("warn", "encryption key cannot open");
      expect(line).toMatchObject({ projectId: "proj-1", reason: expect.any(String) });
      expect(JSON.stringify(line)).not.toContain("sk-lw");
    });

    /** @scenario "The trace-export key is replaced when its token cannot be opened" */
    it("answers the stored replacement on the next call without minting", async () => {
      const { minted, service } = await sealedHarness();

      await service.tokenFor(project);
      expect(await service.tokenFor(project)).toBe("sk-lw-key-2");

      expect(minted).toHaveLength(2);
    });

    /** @scenario "The trace-export key is replaced when its token cannot be opened" */
    it("lets one of two concurrent calls win, revokes the loser's key and answers both alike", async () => {
      const { revoked, repository, service } = await sealedHarness();

      const answers = await Promise.all([service.tokenFor(project), service.tokenFor(project)]);

      expect(answers[0]).toBe(answers[1]);
      const [stored] = await repository.findForProject("proj-1");
      expect(stored).toMatchObject({ token: answers[0] });
      const loser = stored && stored.apiKeyId === "key-2" ? "key-3" : "key-2";
      expect(revoked.toSorted()).toEqual(["key-1", loser]);
    });

    it("stores a fresh key when the row vanishes between the read and the replace", async () => {
      const { minted, revoked, repository, service } = harness();
      await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-old", token: "sk-lw-old" });
      repository.makeUnreadable("proj-1");
      repository.vanishOnNextReplace();

      expect(await service.tokenFor(project)).toBe("sk-lw-key-2");

      expect(revoked).toEqual(["key-1"]);
      expect(await service.tokenFor(project)).toBe("sk-lw-key-2");
      expect(minted).toHaveLength(2);
    });

    it("keeps the minted key and revokes the stale one when the replace landed", async () => {
      const { minted, revoked, repository, service } = harness();
      await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-old", token: "sk-lw-old" });
      repository.makeUnreadable("proj-1");
      repository.failNextWrite({ method: "replaceIfUnchanged", commitFirst: true });

      expect(await service.tokenFor(project)).toBe("sk-lw-key-1");
      expect(revoked).toEqual(["key-old"]);

      expect(await service.tokenFor(project)).toBe("sk-lw-key-1");
      expect(minted).toHaveLength(1);
    });

    it("stops after one hand-off between the paths and revokes every key it minted", async () => {
      const { minted, revoked, repository, service } = harness();
      await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-old", token: "sk-lw-old" });
      repository.makeUnreadable("proj-1");
      repository.vanishOnNextReplace();
      repository.sealNextSave();

      await expect(service.tokenFor(project)).rejects.toBeInstanceOf(
        GatewayTraceExportKeyUnreadableError,
      );

      expect(minted.length).toBeLessThanOrEqual(3);
      expect(revoked).toEqual(minted.map((_, index) => `key-${index + 1}`));
    });

    it("revokes the key it minted and rethrows when the replace throws", async () => {
      const { revoked, repository, service } = harness();
      await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-old", token: "sk-lw-old" });
      repository.makeUnreadable("proj-1");
      repository.failNextWrite({ method: "replaceIfUnchanged" });

      await expect(service.tokenFor(project)).rejects.toThrow("database unavailable");

      expect(revoked).toEqual(["key-1"]);
    });

    /** @scenario "The trace-export key is replaced when its token cannot be opened" */
    it("still names its id for the bundle's version token", async () => {
      const { service } = await sealedHarness();

      expect(await service.findKeyIds("proj-1")).toEqual(["key-1"]);
    });

    /** @scenario "The trace-export key is replaced when its token cannot be opened" */
    it("still answers the new token when revoking the old key fails", async () => {
      const { service } = await sealedHarness({ revokeFails: true });

      expect(await service.tokenFor(project)).toBe("sk-lw-key-2");
    });

    it("warns when the api-key service refuses to revoke the stale key", async () => {
      const { service, lines } = await sealedHarness({ revokeRefused: true });

      await service.tokenFor(project);

      expect(lines.findLine("warn", "refused to revoke")).toMatchObject({
        projectId: "proj-1",
        apiKeyId: "key-1",
      });
    });

    it("warns with the stale key's id, never a token, when revoking it fails", async () => {
      const { service, lines } = await sealedHarness({ revokeFails: true });

      await service.tokenFor(project);

      const line = lines.findLine("warn", "Could not revoke a trace-export key");
      expect(line).toMatchObject({ projectId: "proj-1", apiKeyId: "key-1" });
      expect(JSON.stringify(line)).not.toContain("sk-lw");
    });
  });
});
