/**
 * Connection facts over real Postgres: read through the row's own encryption, holding none of it.
 * @vitest-environment node
 * Spec: modules/staff-access/specs/staff-access-functions-connections.feature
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

import { UnavailableModelProviderCredentialProbeService } from "../../../features/credential-probe/services/unavailable-model-provider-credential-probe.service.ts";
import { ModelProviderConnectionFactsService } from "../../../services/model-provider-connection-facts.service.ts";
import { RegistryModelProviderCatalogService } from "../../../services/registry-model-provider-catalog.service.ts";
import { UnmanagedModelProviderGatewayService } from "../../../services/unmanaged-model-provider-gateway.service.ts";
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
    return `sealed:${Buffer.from(value).toString("base64")}`;
  }

  decrypt(value: string): string {
    if (!value.startsWith("sealed:")) throw new Error("sealed under another secret");
    return Buffer.from(value.slice("sealed:".length), "base64").toString();
  }
}

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("model-provider-connection-facts-integration"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const suffix = randomBytes(5).toString("hex");
const ORG_ID = `org-mpconn-${suffix}`;
const OTHER_ORG_ID = `org-mpconn-other-${suffix}`;
const idOf = (name: string) => `mp-conn-${name}-${suffix}`;
const SECRETS = [
  "acme.example",
  "fake-key-connection",
  "acme-project",
  "fake-header",
  "acme-deployment",
];

const repository = () =>
  PrismaModelProviderRepository.create(
    prisma,
    PrismaModelProviderCredentialMapper.create({ cipher: new SuiteCipher() }),
  );

function row({
  name,
  provider,
  customKeys,
  deploymentMapping = null,
  enabled = true,
  organizationId = ORG_ID,
  createdAt,
}: {
  name: string;
  provider: string;
  customKeys: Record<string, unknown> | null;
  deploymentMapping?: Record<string, string> | null;
  enabled?: boolean;
  organizationId?: string;
  createdAt: string;
}): ModelProvider {
  return {
    id: idOf(name),
    organizationId,
    provider,
    name,
    enabled,
    routingHandle: null,
    customKeys,
    deploymentMapping,
    customModels: [],
    customEmbeddingsModels: [],
    extraHeaders: [{ key: "api-key", value: "fake-header" }],
    rateLimitRpm: null,
    rateLimitTpm: null,
    rateLimitRpd: null,
    fallbackPriorityGlobal: null,
    providerConfig: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    scopes: [{ scopeType: "ORGANIZATION", scopeId: organizationId }],
  } as ModelProvider;
}

const bothAddresses = {
  AZURE_OPENAI_ENDPOINT: "https://direct.acme.example",
  AZURE_API_GATEWAY_BASE_URL: "https://gateway.acme.example",
  AZURE_OPENAI_API_KEY: "fake-key-connection",
};

const ROWS = [
  row({
    name: "vertex",
    provider: "vertex_ai",
    customKeys: {
      VERTEXAI_PROJECT: "acme-project",
      VERTEXAI_LOCATION: "europe-west4",
      GOOGLE_APPLICATION_CREDENTIALS: "fake-key-connection",
    },
    createdAt: "2026-02-01T00:00:00Z",
  }),
  row({
    name: "azure",
    provider: "azure",
    customKeys: bothAddresses,
    deploymentMapping: { "gpt-5": "acme-deployment" },
    createdAt: "2026-01-01T00:00:00Z",
  }),
  row({
    name: "unreadable",
    provider: "azure",
    customKeys: bothAddresses,
    deploymentMapping: { "gpt-5": "acme-deployment" },
    createdAt: "2026-03-01T00:00:00Z",
  }),
  row({
    name: "off",
    provider: "azure",
    customKeys: null,
    enabled: false,
    createdAt: "2026-04-01T00:00:00Z",
  }),
  row({
    name: "openai",
    provider: "openai",
    customKeys: { OPENAI_API_KEY: "fake-key-connection" },
    createdAt: "2026-01-02T00:00:00Z",
  }),
  row({
    name: "elsewhere",
    provider: "azure",
    customKeys: bothAddresses,
    organizationId: OTHER_ORG_ID,
    createdAt: "2026-01-03T00:00:00Z",
  }),
];

describe.skipIf(!databaseUrl)("model provider connection facts against real Postgres", () => {
  beforeAll(async () => {
    for (const id of [ORG_ID, OTHER_ORG_ID]) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    for (const provider of ROWS) {
      await repository().create(provider, { userId: null, apiKeyId: null });
      await prisma.modelProvider.update({
        where: { id: provider.id },
        // No screen or endpoint writes the mapping; rows saved before still hold one.
        data: {
          createdAt: provider.createdAt,
          deploymentMapping: provider.deploymentMapping ?? undefined,
        },
      });
    }
    await prisma.modelProvider.update({
      where: { id: idOf("unreadable") },
      data: { customKeys: "sealed-under-a-rotated-secret" },
    });
  }, 120_000);

  afterAll(async () => {
    const owned = { organizationId: { in: [ORG_ID, OTHER_ORG_ID] } };
    await prisma.gatewayChangeEvent.deleteMany({ where: owned });
    await prisma.modelProvider.deleteMany({ where: owned });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_ID, OTHER_ORG_ID] } } });
    await connection?.closeOnce();
  }, 120_000);

  describe("when the organization's connection facts are read", () => {
    /** @scenario "Connection facts read encrypted settings and hold none of them" */
    it("answers each Azure and Vertex AI row oldest first, and nothing the rows save", async () => {
      const facts = await ModelProviderConnectionFactsService.create({
        repository: repository(),
        catalog: RegistryModelProviderCatalogService.create({
          managed: UnmanagedModelProviderGatewayService.create(),
          probe: UnavailableModelProviderCredentialProbeService.create(),
          systemProviderEnvironment: {},
          isSaas: false,
        }),
      }).findForOrganization({ organizationId: ORG_ID });

      expect(facts).toEqual([
        {
          id: idOf("azure"),
          provider: "azure",
          enabled: true,
          readable: true,
          directEndpointSet: true,
          ownGatewaySet: true,
          deploymentNameDiffers: true,
        },
        {
          id: idOf("vertex"),
          provider: "vertex_ai",
          enabled: true,
          readable: true,
          region: "europe-west4",
        },
        {
          id: idOf("unreadable"),
          provider: "azure",
          enabled: true,
          readable: false,
          directEndpointSet: null,
          ownGatewaySet: null,
          deploymentNameDiffers: true,
        },
        {
          id: idOf("off"),
          provider: "azure",
          enabled: false,
          readable: true,
          directEndpointSet: false,
          ownGatewaySet: false,
          deploymentNameDiffers: false,
        },
      ]);
      const answered = JSON.stringify(facts);
      for (const secret of SECRETS) expect(answered).not.toContain(secret);
    });
  });
});
