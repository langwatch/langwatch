/**
 * The configuration the gateway builds for a project's managed model key carries `hosted_models`
 * with the exact names the Go decoder reads (config_wire.go).
 * Spec: specs/ai-gateway/langwatch-models-catalogue.feature
 */
import type { ModelProvider, VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import {
  GatewayScopeResolutionRepository,
  type GatewayRoutingPolicyOrder,
} from "../../repositories/gateway-scope-resolution.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayConfigAssemblyService } from "../gateway-config-assembly.service.ts";
import { GatewayConfigMaterialiserService } from "../gateway-config-materialisation.service.ts";
import { GatewayScopeResolutionService } from "../gateway-scope-resolution.service.ts";

const AT = Temporal.Instant.from("2026-12-01T00:00:00.000Z");

/** A project with no model provider of its own. */
class ProjectWithoutProviders extends GatewayScopeResolutionRepository {
  async findManagedKeyConnectServices(): Promise<string[]> {
    return [];
  }

  async findProvidersReachableFromScopes(): Promise<ModelProvider[]> {
    return [];
  }

  async findRoutingPolicyOrder(): Promise<GatewayRoutingPolicyOrder | null> {
    return null;
  }
}

function keyOf({
  id,
  purpose,
}: {
  id: string;
  purpose: VirtualKeyWithScopes["purpose"];
}): VirtualKeyWithScopes {
  return {
    id,
    organizationId: "org-1",
    name: "LangWatch models",
    description: null,
    status: "ACTIVE",
    purpose,
    externalId: null,
    metadata: {},
    disabledAt: null,
    disabledReason: null,
    expiresAt: null,
    hashedSecret: "hashed",
    displayPrefix: "vk-lw-",
    principalUserId: null,
    traceProjectId: null,
    config: {},
    revision: 1n,
    previousHashedSecret: null,
    previousSecretValidUntil: null,
    revokedAt: null,
    revokedById: null,
    createdAt: AT,
    updatedAt: AT,
    createdById: "system:read-through-mint",
    lastUsedAt: null,
    routingPolicyId: null,
    routingMode: "FALLBACK_ALL",
    scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
    principalUser: null,
    routingPolicy: null,
  };
}

async function bundleFor(key: VirtualKeyWithScopes) {
  const projects = createApiFixture<ProjectApi>({
    listNamesByIds: async () => [],
    findTraceDestination: async () => null,
  });
  const platformProviders = createApiFixture<ModelProviderApi>({
    platformProviderChain: async () => [],
  });
  const repository = new ProjectWithoutProviders();
  const materialiser = GatewayConfigMaterialiserService.create({
    scopeResolution: GatewayScopeResolutionService.create({
      repository,
      platformProviders,
      projects,
    }),
    projects,
    chRepo: null,
    budgetDecisions: memoryGatewayService({ store: MemoryGatewayStore.create({}), projects })
      .service,
    modelProviders: createApiFixture<ModelProviderApi>({}),
    assembly: GatewayConfigAssemblyService.create({ repository, platformProviders, projects }),
  });
  return JSON.parse(JSON.stringify(await materialiser.materialise(key))) as Record<string, unknown>;
}

describe("the configuration of a project's managed model key", () => {
  describe("when the key is the project's LangWatch models key", () => {
    // supports: "A full-access LangWatch key is accepted for the LangWatch models"
    it("lists the offered LangWatch models under the Go names, a 0 price sent as 0", async () => {
      const wire = await bundleFor(keyOf({ id: "lwm_project-1", purpose: "LANGWATCH_MODELS" }));

      expect(wire.hosted_models).toEqual([
        {
          id: "langwatch/instant-preview",
          aliases: ["langwatch/instant-evals"],
          owned_by: "langwatch",
          pricing: { input_per_1m_tokens_usd: 0.055, output_per_1m_tokens_usd: 0 },
        },
        {
          id: "langwatch/evals-preview",
          aliases: [],
          owned_by: "langwatch",
          pricing: { input_per_1m_tokens_usd: 0.13, output_per_1m_tokens_usd: 0.65 },
        },
        {
          id: "langwatch/pii-redaction-1",
          aliases: [],
          owned_by: "langwatch",
          pricing: { per_1m_characters_usd: 0.5 },
        },
      ]);
    });
  });

  describe("when the key is a customer's own key", () => {
    it("carries no hosted_models", async () => {
      const wire = await bundleFor(keyOf({ id: "vk-customer", purpose: "USER" }));

      expect(wire).not.toHaveProperty("hosted_models");
    });
  });
});
