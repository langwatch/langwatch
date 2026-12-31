/**
 * An Azure row that saved a gateway URL and keeps its key in an `api-key` header, as the settings
 * drawer saves it, gives the AI gateway that header's value as its key.
 * Covers specs/model-providers/azure-api-gateway-credentials.feature.
 */

import type { ModelProvider } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { PrismaGatewayScopeResolutionRepository } from "../repositories/prisma/prisma.gateway-scope-resolution.repository.ts";
import type { GatewayModelProviderCredentials } from "../rules/gateway-config-wire.rules.ts";
import { GatewayConfigAssemblyService } from "../services/gateway-config-assembly.service.ts";

const assembly = GatewayConfigAssemblyService.create({
  repository: PrismaGatewayScopeResolutionRepository.create({ database: {} as never }),
  platformProviders: createApiFixture<ModelProviderApi>({
    platformProviderChain: () => Promise.resolve([]),
  }),
  projects: createApiFixture<ProjectApi>(),
});

const AT = Temporal.Instant.from("2026-09-01T00:00:00.000Z");

const azureRow = ({
  customKeys,
  extraHeaders,
}: {
  customKeys: Record<string, string>;
  extraHeaders: { key: string; value: string }[] | null;
}): ModelProvider => ({
  id: "mp_azure",
  name: "azure",
  provider: "azure",
  routingHandle: null,
  enabled: true,
  customKeys,
  extraHeaders,
  customModels: null,
  customEmbeddingsModels: null,
  deploymentMapping: null,
  rateLimitRpm: null,
  rateLimitTpm: null,
  rateLimitRpd: null,
  rotationPolicy: "MANUAL",
  providerConfig: null,
  fallbackPriorityGlobal: null,
  langySkipPermissionsModels: null,
  healthStatus: "HEALTHY",
  circuitOpenedAt: null,
  lastHealthCheckAt: null,
  disabledAt: null,
  createdAt: AT,
  updatedAt: AT,
  organizationId: "org_acme",
});

const credentialsPort: GatewayModelProviderCredentials = {
  readCustomKeys: (stored: unknown) => stored as Record<string, unknown>,
};

const GATEWAY = { AZURE_API_GATEWAY_BASE_URL: "https://gateway.acme.test/azure" };

describe("buildCredentials for an Azure gateway row", () => {
  describe("given a gateway URL, no key and an api-key header", () => {
    /** @scenario "A gateway provider's saved api-key header is its key" */
    it.each(["api-key", "API-Key"])("uses the %s header's value as the key", (header) => {
      const credentials = assembly.buildCredentials(
        azureRow({
          customKeys: GATEWAY,
          extraHeaders: [{ key: header, value: "header-azure-key" }],
        }),
        credentialsPort,
      );

      expect(credentials).toMatchObject({
        api_key: "header-azure-key",
        endpoint: "https://gateway.acme.test/azure",
      });
    });
  });

  describe("given a gateway URL and no version", () => {
    /** @scenario "A gateway saved without a version gets the default one" */
    it("sends the gateway's default version, and a saved one as saved", () => {
      const versionOf = (customKeys: Record<string, string>) =>
        assembly.buildCredentials(azureRow({ customKeys, extraHeaders: null }), credentialsPort)
          .api_version;

      expect(versionOf(GATEWAY)).toBe("2024-05-01-preview");
      expect(versionOf({ ...GATEWAY, AZURE_API_GATEWAY_VERSION: "2024-10-21" })).toBe("2024-10-21");
      expect(versionOf({ AZURE_OPENAI_ENDPOINT: "https://acme.openai.azure.com" })).toBe("");
    });
  });

  describe("given a gateway URL with neither key nor header", () => {
    it("leaves the key empty, for the gateway to refuse", () => {
      const credentials = assembly.buildCredentials(
        azureRow({ customKeys: GATEWAY, extraHeaders: null }),
        credentialsPort,
      );

      expect(credentials).toMatchObject({ api_key: "" });
    });
  });
});
