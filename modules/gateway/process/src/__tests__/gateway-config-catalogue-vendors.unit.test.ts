/**
 * The gateway declares a hosted provider's catalogue models from the model-provider contract's
 * vendor map, the same one the app lists them by.
 * Spec: specs/model-providers/provider-catalogue-vendors.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryGatewayScopeResolutionRepository } from "../repositories/memory/memory.gateway-scope-resolution.repository.ts";
import { MemoryGatewayStore } from "../repositories/memory/memory.gateway.store.ts";
import { GatewayConfigAssemblyService } from "../services/gateway-config-assembly.service.ts";

const assembly = GatewayConfigAssemblyService.create({
  repository: MemoryGatewayScopeResolutionRepository.create(MemoryGatewayStore.create()),
  platformProviders: createApiFixture<ModelProviderApi>({
    platformProviderChain: () => Promise.resolve([]),
  }),
  projects: createApiFixture<ProjectApi>(),
});

describe("findDeclaredModelsForProvider", () => {
  describe("when the provider is Voyage", () => {
    /** @scenario The gateway declares a provider's models from the same map */
    it("declares the models of voyageai and voyage by their bare ids", () => {
      const declared = assembly.findDeclaredModelsForProvider({
        provider: "voyage",
        customModels: null,
        customEmbeddingsModels: null,
      });

      expect(declared).toContain("voyage-4");
      expect(declared).toContain("voyage-3.5");
      expect(declared.some((id) => id.includes("/"))).toBe(false);
    });
  });
});
