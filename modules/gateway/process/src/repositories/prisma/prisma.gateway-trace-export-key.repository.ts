import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { isSealedUnderAnotherKey } from "@langwatch/process-stores";

import {
  GatewayTraceExportKeyRepository,
  type FoundGatewayTraceExportKey,
  type StoredGatewayTraceExportKey,
} from "../gateway-trace-export-key.repository.ts";
import type { GatewayCipher } from "../gateway.repositories.ts";

const STORED = { projectId: true, apiKeyId: true, encryptedToken: true } as const;

/** The key in Postgres: the token rests sealed in `encryptedToken`. */
export class PrismaGatewayTraceExportKeyRepository extends GatewayTraceExportKeyRepository {
  private constructor(
    private readonly prisma: PrismaClient,
    private readonly cipher: GatewayCipher,
  ) {
    super();
  }

  static create({
    prisma,
    cipher,
  }: Readonly<{
    prisma: PrismaClient;
    cipher: GatewayCipher;
  }>): PrismaGatewayTraceExportKeyRepository {
    return new PrismaGatewayTraceExportKeyRepository(prisma, cipher);
  }

  async findForProject(projectId: string): Promise<FoundGatewayTraceExportKey[]> {
    const rows = await this.prisma.gatewayTraceExportKey.findMany({
      where: { projectId },
      select: STORED,
    });
    return rows.map((row) => this.#opened(row));
  }

  async findApiKeyIds(projectId: string): Promise<string[]> {
    const rows = await this.prisma.gatewayTraceExportKey.findMany({
      where: { projectId },
      select: { apiKeyId: true },
    });
    return rows.map((row) => row.apiKeyId);
  }

  async saveFirst(key: StoredGatewayTraceExportKey): Promise<FoundGatewayTraceExportKey> {
    const kept = await this.prisma.gatewayTraceExportKey.upsert({
      where: { projectId: key.projectId },
      create: {
        projectId: key.projectId,
        apiKeyId: key.apiKeyId,
        encryptedToken: this.cipher.encrypt(key.token),
      },
      update: {},
      select: STORED,
    });
    return this.#opened(kept);
  }

  async replaceIfUnchanged({
    key,
    replacingApiKeyId,
  }: Readonly<{ key: StoredGatewayTraceExportKey; replacingApiKeyId: string }>): Promise<boolean> {
    // Raw so the UPDATE itself evaluates the guard; two writers cannot both pass it.
    const updated = await this.prisma.$executeRaw`
      UPDATE "GatewayTraceExportKey"
         SET "apiKeyId" = ${key.apiKeyId},
             "encryptedToken" = ${this.cipher.encrypt(key.token)}
       WHERE "projectId" = ${key.projectId}
         AND "apiKeyId" = ${replacingApiKeyId}
    `;
    return updated === 1;
  }

  #opened(row: {
    projectId: string;
    apiKeyId: string;
    encryptedToken: string;
  }): FoundGatewayTraceExportKey {
    try {
      return {
        projectId: row.projectId,
        apiKeyId: row.apiKeyId,
        token: this.cipher.decrypt(row.encryptedToken),
      };
    } catch (error) {
      // Only a wrong key is unreadable; a misconfigured cipher must never lead to a replacement.
      if (!isSealedUnderAnotherKey(error)) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return { projectId: row.projectId, apiKeyId: row.apiKeyId, unreadable: true, reason };
    }
  }
}
