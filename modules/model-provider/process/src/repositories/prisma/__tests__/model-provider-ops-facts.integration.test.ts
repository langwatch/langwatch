/**
 * Staff ops facts over real Postgres: the stored-key flag comes from how the column reads back,
 * so a key this process cannot open still counts as stored.
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-functions-providers.feature
 */
import { randomBytes } from "node:crypto";

import type { ModelProvider } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { opsFingerprintKeyOf } from "../../../rules/model-provider-ops.rules.ts";
import { ModelProviderOpsFactsService } from "../../../services/model-provider-ops-facts.service.ts";
import { ModelProviderCredentialCipher } from "../../model-provider.repository.ts";
import { PrismaModelProviderCredentialMapper } from "../prisma.model-provider-credential.mapper.ts";
import { PrismaModelProviderRepository } from "../prisma.model-provider.repository.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

/** Opens only what it sealed itself; anything else is a key sealed under another secret. */
class SuiteCipher extends ModelProviderCredentialCipher {
  encrypt(value: string): string {
    return `sealed:${value}`;
  }

  decrypt(value: string): string {
    if (!value.startsWith("sealed:")) throw new Error("sealed under another secret");
    return value.slice("sealed:".length);
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("model-provider-ops-facts-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const suffix = randomBytes(5).toString("hex");
const ORG_ID = `org-mpops-${suffix}`;
const READABLE_ID = `mp-readable-${suffix}`;
const UNREADABLE_ID = `mp-unreadable-${suffix}`;
const KEYLESS_ID = `mp-keyless-${suffix}`;
const KEY = "fake-key-ops";

const repository = () =>
  PrismaModelProviderRepository.create(
    prisma,
    PrismaModelProviderCredentialMapper.create({ cipher: new SuiteCipher() }),
  );

function row(id: string, customKeys: Record<string, unknown> | null): ModelProvider {
  return {
    id,
    organizationId: ORG_ID,
    provider: "openai",
    name: id,
    enabled: true,
    routingHandle: null,
    customKeys,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG_ID }],
  } as ModelProvider;
}

describe.skipIf(!databaseUrl)("model provider ops facts against real Postgres", () => {
  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: ORG_ID, name: `Ops Facts ${suffix}`, slug: `mpops-${suffix}` },
    });
    const lineage = { userId: null, apiKeyId: null };
    await repository().create(row(READABLE_ID, { OPENAI_API_KEY: KEY }), lineage);
    await repository().create(row(UNREADABLE_ID, { OPENAI_API_KEY: KEY }), lineage);
    await repository().create(row(KEYLESS_ID, null), lineage);
    await prisma.modelProvider.update({
      where: { id: UNREADABLE_ID },
      data: { customKeys: "sealed-under-a-rotated-secret" },
    });
  }, 120_000);

  afterAll(async () => {
    await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.modelProvider.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    await connection?.closeOnce();
  }, 120_000);

  describe("when staff read the organization's provider rows", () => {
    /** @scenario "A provider whose stored key cannot be read says a key is stored with no fingerprint" */
    it("says a key is stored for an unreadable row, with no fingerprint, in one read", async () => {
      const facts = await ModelProviderOpsFactsService.create({
        repository: repository(),
        fingerprintKey: opsFingerprintKeyOf("test-key-pepper"),
      }).findForOrganization({ organizationId: ORG_ID });
      const byId = new Map(facts.map((fact) => [fact.id, fact]));

      expect(byId.get(UNREADABLE_ID)).toMatchObject({ hasStoredKey: true, keyFingerprint: null });
      expect(byId.get(READABLE_ID)?.hasStoredKey).toBe(true);
      expect(byId.get(READABLE_ID)?.keyFingerprint).toMatch(/^[0-9a-f]{8}$/);
      expect(byId.get(KEYLESS_ID)).toMatchObject({ hasStoredKey: false, keyFingerprint: null });
      expect(JSON.stringify(facts)).not.toContain(KEY);
    });
  });
});
