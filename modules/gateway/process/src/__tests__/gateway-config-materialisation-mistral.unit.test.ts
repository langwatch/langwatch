/**
 * Mistral is credentialed with an API key and an optional base URL; the gateway defaults it to
 * Mistral's EU endpoint. The config assembly is where both leave the control plane.
 * Covers specs/model-providers/mistral-provider.feature.
 */

import type { ModelProvider } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryGatewayScopeResolutionRepository } from "../repositories/memory/memory.gateway-scope-resolution.repository.ts";
import { MemoryGatewayStore } from "../repositories/memory/memory.gateway.store.ts";
import {
  buildProviderSlot,
  type GatewayModelProviderCredentials,
} from "../rules/gateway-config-wire.rules.ts";
import { GatewayConfigAssemblyService } from "../services/gateway-config-assembly.service.ts";

const assembly = GatewayConfigAssemblyService.create({
  repository: MemoryGatewayScopeResolutionRepository.create(MemoryGatewayStore.create()),
  platformProviders: createApiFixture<ModelProviderApi>({
    platformProviderChain: () => Promise.resolve([]),
  }),
  projects: createApiFixture<ProjectApi>(),
});

const credentialReader: GatewayModelProviderCredentials = {
  readCustomKeys: (stored: unknown) => stored as Record<string, unknown>,
};

const AT = Temporal.Instant.from("2026-12-22T00:00:00.000Z");

const mistralRow = (customKeys: Record<string, string>): ModelProvider => ({
  id: "mp_mistral",
  name: "mistral",
  provider: "mistral",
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
  organizationId: "org_mistral",
});

describe("buildProviderSlot for mistral", () => {
  describe("given a credential saved with an API key only", () => {
    /** @scenario A Mistral credential reaches the gateway with its API key */
    it("carries the API key and leaves the endpoint to the gateway", () => {
      const slot = buildProviderSlot({
        mp: mistralRow({ MISTRAL_API_KEY: "mistral-test-key" }),
        index: 0,
        credentialReader,
        assembly,
      });

      expect(slot.type).toBe("mistral");
      expect(slot.credentials).toEqual({ api_key: "mistral-test-key" });
      expect(slot.base_url).toBeUndefined();
    });
  });

  describe("given a credential saved with a base URL", () => {
    /** @scenario A saved Mistral base URL reaches the gateway */
    it("carries that base URL", () => {
      const slot = buildProviderSlot({
        mp: mistralRow({
          MISTRAL_API_KEY: "mistral-test-key",
          MISTRAL_BASE_URL: "https://mistral-proxy.internal/v1",
        }),
        index: 0,
        credentialReader,
        assembly,
      });

      expect(slot.base_url).toBe("https://mistral-proxy.internal/v1");
    });
  });
});

describe("findDeclaredModelsForProvider", () => {
  describe("when the provider is Mistral", () => {
    /** @scenario The gateway knows which models a Mistral key serves */
    it("declares the catalog's Mistral models by their bare ids", () => {
      const declared = assembly.findDeclaredModelsForProvider({
        provider: "mistral",
        customModels: null,
        customEmbeddingsModels: null,
      });

      expect(declared).toContain("mistral-5-nano");
      expect(declared).toContain("mistral-5-flash");
      expect(declared).toContain("mistral-large-2512");
      expect(declared.some((id) => id.startsWith("mistralai/"))).toBe(false);
    });
  });
});
