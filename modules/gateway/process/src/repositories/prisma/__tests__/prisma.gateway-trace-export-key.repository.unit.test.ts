/**
 * The trace export key's Postgres row: the token rests sealed in `encryptedToken`, the first
 * stored key wins, and both read back opened.
 * Spec: specs/ai-gateway/governance/vk-config-bundle.feature
 */
import { SealedUnderAnotherKeyError } from "@langwatch/process-stores";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { describe, expect, it } from "vitest";

import { PrismaGatewayTraceExportKeyRepository } from "../prisma.gateway-trace-export-key.repository.ts";

const cipher = {
  encrypt: (plaintext: string) => `sealed(${plaintext})`,
  decrypt: (ciphertext: string) => ciphertext.replace(/^sealed\((.*)\)$/, "$1"),
};

type Row = { projectId: string; apiKeyId: string; encryptedToken: string };

function keyTable() {
  const rows = new Map<string, Row>();
  const database = prismaDouble({
    gatewayTraceExportKey: {
      // One project per test, so a read answers every row.
      findMany: () => Promise.resolve([...rows.values()]),
      upsert: (args: { create: Row }) => {
        const kept = rows.get(args.create.projectId) ?? args.create;
        rows.set(kept.projectId, kept);
        return Promise.resolve(kept);
      },
    },
  });
  return {
    rows,
    repository: PrismaGatewayTraceExportKeyRepository.create({ prisma: database, cipher }),
  };
}

describe("PrismaGatewayTraceExportKeyRepository", () => {
  describe("when a project's first key is stored", () => {
    /** @scenario "The bundle exports spans with a trace-export key, never the project key" */
    it("rests the token encrypted and reads it back whole", async () => {
      const { rows, repository } = keyTable();

      const kept = await repository.saveFirst({
        projectId: "proj-1",
        apiKeyId: "key-1",
        token: "sk-lw-key-1",
      });

      expect(rows.get("proj-1")?.encryptedToken).toBe(cipher.encrypt("sk-lw-key-1"));
      expect(kept).toEqual({ projectId: "proj-1", apiKeyId: "key-1", token: "sk-lw-key-1" });
      expect(await repository.findForProject("proj-1")).toEqual([kept]);
    });
  });

  describe("when a second mint races the first", () => {
    it("answers the first stored key, opened", async () => {
      const { repository } = keyTable();
      await repository.saveFirst({ projectId: "proj-1", apiKeyId: "key-1", token: "sk-lw-first" });

      const kept = await repository.saveFirst({
        projectId: "proj-1",
        apiKeyId: "key-2",
        token: "sk-lw-second",
      });

      expect(kept).toEqual({ projectId: "proj-1", apiKeyId: "key-1", token: "sk-lw-first" });
    });
  });

  describe("when the stored token was sealed under another key", () => {
    const refusing = {
      encrypt: cipher.encrypt,
      decrypt: (ciphertext: string) => {
        if (ciphertext === "foreign") throw new SealedUnderAnotherKeyError();
        if (ciphertext === "malformed") throw new Error("malformed iv");
        return cipher.decrypt(ciphertext);
      },
    };

    it("reads the row as unreadable instead of throwing, keeping its key id", async () => {
      const { rows } = keyTable();
      rows.set("proj-1", { projectId: "proj-1", apiKeyId: "key-1", encryptedToken: "foreign" });
      const database = prismaDouble({
        gatewayTraceExportKey: { findMany: () => Promise.resolve([...rows.values()]) },
      });
      const repository = PrismaGatewayTraceExportKeyRepository.create({
        prisma: database,
        cipher: refusing,
      });

      expect(await repository.findForProject("proj-1")).toEqual([
        {
          projectId: "proj-1",
          apiKeyId: "key-1",
          unreadable: true,
          reason: new SealedUnderAnotherKeyError().message,
        },
      ]);
      expect(await repository.findApiKeyIds("proj-1")).toEqual(["key-1"]);
    });

    it("throws for a token the cipher refuses for a reason other than the key", async () => {
      const { rows } = keyTable();
      rows.set("proj-1", { projectId: "proj-1", apiKeyId: "key-1", encryptedToken: "malformed" });
      const database = prismaDouble({
        gatewayTraceExportKey: { findMany: () => Promise.resolve([...rows.values()]) },
      });
      const repository = PrismaGatewayTraceExportKeyRepository.create({
        prisma: database,
        cipher: refusing,
      });

      await expect(repository.findForProject("proj-1")).rejects.toThrow("malformed iv");
    });
  });
});
