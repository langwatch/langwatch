/**
 * Doubleword is credentialed with an API key only, and its catalog ids carry
 * the vendor's own slash. The config assembly is where both leave the control
 * plane for the gateway. Covers specs/model-providers/doubleword-provider.feature.
 */

import type { ModelProvider } from "@langwatch/gateway-contract";
import { llmModels, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryGatewayScopeResolutionRepository } from "../repositories/memory/memory.gateway-scope-resolution.repository.ts";
import { MemoryGatewayStore } from "../repositories/memory/memory.gateway.store.ts";
import type { GatewayModelProviderCredentials } from "../rules/gateway-config-wire.rules.ts";
import { GatewayConfigAssemblyService } from "../services/gateway-config-assembly.service.ts";

const assembly = GatewayConfigAssemblyService.create({
  repository: MemoryGatewayScopeResolutionRepository.create(MemoryGatewayStore.create()),
  platformProviders: createApiFixture<ModelProviderApi>({
    platformProviderChain: () => Promise.resolve([]),
  }),
  projects: createApiFixture<ProjectApi>(),
});

const credentialsPort: GatewayModelProviderCredentials = {
  readCustomKeys: (stored: unknown) => stored as Record<string, unknown>,
};

const AT = Temporal.Instant.from("2026-10-01T00:00:00.000Z");

const doublewordRow = (customKeys: Record<string, string>): ModelProvider => ({
  id: "mp_doubleword",
  name: "doubleword",
  provider: "doubleword",
  routingHandle: null,
  enabled: true,
  customKeys,
  extraHeaders: null,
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
  organizationId: "org_doubleword",
});

describe("buildCredentials for doubleword", () => {
  describe("given a credential saved with an API key", () => {
    /** @scenario A Doubleword credential reaches the gateway with its API key */
    it("carries the API key", () => {
      const credentials = assembly.buildCredentials(
        doublewordRow({ DOUBLEWORD_API_KEY: "sk-dw-test" }),
        credentialsPort,
      );

      expect(credentials).toEqual({ api_key: "sk-dw-test" });
    });
  });
});

describe("findDeclaredModelsForProvider", () => {
  describe("when the provider is Doubleword", () => {
    /** @scenario The gateway knows which models a Doubleword key serves */
    it("declares its catalog models with the vendor slash kept", () => {
      const declared = assembly.findDeclaredModelsForProvider({
        provider: "doubleword",
        customModels: null,
        customEmbeddingsModels: null,
      });

      // Read, not pinned: Doubleword retires models, and the weekly sync follows it.
      const inCatalog = Object.keys(llmModels.models)
        .filter((id) => /^doubleword\/[^/]+\/[^/]+$/.test(id))
        .map((id) => id.slice("doubleword/".length));
      expect(inCatalog).not.toEqual([]);
      expect(declared).toEqual(expect.arrayContaining(inCatalog));
      expect(declared.some((id) => id.startsWith("doubleword/"))).toBe(false);
    });
  });
});
