/**
 * A key's trace content rides its gateway bundle, so the gateway can leave message bodies off
 * that key's spans. Spec: specs/ai-gateway/trace-content.feature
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

const AT = Temporal.Instant.from("2026-12-06T00:00:00.000Z");
const ORGANIZATION_ID = "org-langwatch";

class NoProviders extends GatewayScopeResolutionRepository {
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

function keyWithConfig(config: Record<string, unknown>): VirtualKeyWithScopes {
  return {
    id: "vk-screening",
    organizationId: ORGANIZATION_ID,
    name: "Sign-up screening",
    description: null,
    status: "ACTIVE",
    purpose: "USER",
    externalId: null,
    metadata: {},
    disabledAt: null,
    disabledReason: null,
    expiresAt: null,
    hashedSecret: "hashed",
    displayPrefix: "vk-lw-",
    principalUserId: null,
    traceProjectId: null,
    config,
    revision: 1n,
    previousHashedSecret: null,
    previousSecretValidUntil: null,
    revokedAt: null,
    revokedById: null,
    createdAt: AT,
    updatedAt: AT,
    createdById: "operator",
    lastUsedAt: null,
    routingPolicyId: null,
    routingMode: "NONE",
    scopes: [{ scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID }],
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
  const repository = new NoProviders();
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
    modelProviders: createApiFixture<ModelProviderApi>({
      getGatewayKeysEpoch: () => "",
      privateEndpointBindingsForOrganization: async () => [],
    }),
    assembly: GatewayConfigAssemblyService.create({ repository, platformProviders, projects }),
  });
  return materialiser.materialise(key);
}

describe("the gateway bundle of a key", () => {
  describe("when its config sets traceContent structural", () => {
    /** @scenario "The gateway bundle carries the key's trace content" */
    it("carries trace_content structural", async () => {
      const bundle = await bundleFor(keyWithConfig({ traceContent: "structural" }));

      expect(bundle.trace_content).toBe("structural");
    });
  });

  describe("when its config says nothing about trace content", () => {
    it("carries trace_content content", async () => {
      const bundle = await bundleFor(keyWithConfig({}));

      expect(bundle.trace_content).toBe("content");
    });
  });
});
