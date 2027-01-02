/**
 * The configuration the gateway builds for a project's managed model key carries `hosted_models`
 * with the exact names the Go decoder reads (config_wire.go), and none of the project's reach.
 * Specs: specs/ai-gateway/langwatch-models-catalogue.feature, langwatch-models-api-key-door.feature
 */
import { createHash } from "node:crypto";

import type { ModelProvider, VirtualKeyWithScopes } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { answerDnsFrom } from "../../__tests__/support/fake-dns.fixture.ts";
import { memoryBudgetSeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import {
  GatewayScopeResolutionRepository,
  type GatewayRoutingPolicyOrder,
} from "../../repositories/gateway-scope-resolution.repository.ts";
import { MemoryGatewayA2aTargetRepository } from "../../repositories/memory/memory.gateway-a2a-target.repository.ts";
import { MemoryGatewayChangeEventsRepository } from "../../repositories/memory/memory.gateway-change-event.repository.ts";
import { MemoryGatewayScopeResolutionRepository } from "../../repositories/memory/memory.gateway-scope-resolution.repository.ts";
import {
  MemoryGatewayStore,
  memoryGatewayModelProvider,
} from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayA2aTargetService } from "../gateway-a2a-target.service.ts";
import { GatewayConfigAssemblyService } from "../gateway-config-assembly.service.ts";
import { GatewayConfigMaterialiserService } from "../gateway-config-materialisation.service.ts";
import { GatewayScopeResolutionService } from "../gateway-scope-resolution.service.ts";

/** The published prices, in USD per 1M input tokens. */
const EVALS_USD_UNDER_8K = 0.08;
const EVALS_USD_FROM_8K = 0.31;
const EVALS_PRICING_VERSION = "2027-01-07.prod-12";
const JUDGE_USD_UNDER_8K = 0.35;
const JUDGE_USD_FROM_8K = 0.2;
const JUDGE_PRICING_VERSION = "2027-01-07.prod-12";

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

function bareMaterialiser() {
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
    modelProviders: createApiFixture<ModelProviderApi>({
      getGatewayKeysEpoch: () => "",
      privateEndpointBindingsForOrganization: async () => [],
    }),
    assembly: GatewayConfigAssemblyService.create({ repository, platformProviders, projects }),
  });
  return materialiser;
}

async function bundleFor(key: VirtualKeyWithScopes) {
  const materialiser = bareMaterialiser();
  return JSON.parse(JSON.stringify(await materialiser.materialise(key))) as Record<string, unknown>;
}

/** A project with its own provider (and a key for it), a budget and an agent. */
async function bundleInReachingProject(
  key: VirtualKeyWithScopes,
  { budgetOn = "organization" }: { budgetOn?: "organization" | "project" } = {},
) {
  const store = MemoryGatewayStore.create({
    modelProviders: [
      memoryGatewayModelProvider({
        id: "mp_project",
        name: "Project OpenAI",
        provider: "openai",
        organizationId: "org-1",
        scopes: [{ scopeType: "PROJECT", scopeId: "project-1" }],
      }),
    ],
  });
  const budget =
    budgetOn === "project"
      ? memoryBudgetSeed({
          id: "b_project",
          organizationId: "org-1",
          scopeType: "PROJECT",
          scopeId: "project-1",
          onBreach: "BLOCK",
        })
      : memoryBudgetSeed({
          id: "b_org",
          organizationId: "org-1",
          scopeType: "ORGANIZATION",
          scopeId: "org-1",
        });
  store.budgets.set(budget.id, budget);
  const projects = createApiFixture<ProjectApi>({
    listNamesByIds: async () => [],
    findTraceDestination: async (projectId) =>
      key.traceProjectId === projectId
        ? { id: projectId, teamId: "team-1", archivedAt: null, kind: "standard" }
        : null,
  });
  const a2aTargets = GatewayA2aTargetService.create({
    repository: MemoryGatewayA2aTargetRepository.create(),
    changeEvents: MemoryGatewayChangeEventsRepository.create(),
    auditLog: { append: async () => {} },
    projects,
    transactions: { run: (work) => work({}) },
    destinationPolicy: { blockLocal: false, allowedHosts: [] },
  });
  await a2aTargets.create({
    organizationId: "org-1",
    projectId: null,
    name: "billing",
    agentName: "Billing agent",
    cardUrl: "https://billing.acme.test/.well-known/agent-card.json",
    upstreamUrl: "https://billing.acme.test/a2a",
    actorUserId: "user_1",
  });
  const getGatewayCustomKeys = vi.fn<ModelProviderApi["getGatewayCustomKeys"]>(
    async ({ modelProviderId }) => ({
      id: modelProviderId,
      provider: "openai",
      organizationId: "org-1",
      customKeys: { OPENAI_API_KEY: "sk-project-openai" },
    }),
  );
  const repository = MemoryGatewayScopeResolutionRepository.create(store);
  const platformProviders = createApiFixture<ModelProviderApi>({
    platformProviderChain: async () => [],
  });
  const materialiser = GatewayConfigMaterialiserService.create({
    scopeResolution: GatewayScopeResolutionService.create({
      repository,
      platformProviders,
      projects,
    }),
    projects,
    chRepo: null,
    budgetDecisions: memoryGatewayService({ store, projects }).service,
    modelProviders: createApiFixture<ModelProviderApi>({
      getGatewayCustomKeys,
      getGatewayKeysEpoch: () => "",
      privateEndpointBindingsForOrganization: async () => [],
    }),
    assembly: GatewayConfigAssemblyService.create({ repository, platformProviders, projects }),
    a2aTargets,
  });
  const wire = JSON.parse(JSON.stringify(await materialiser.materialise(key))) as {
    hosted_models?: unknown[];
    providers: unknown[];
    fallback: { chain: unknown[] };
    budgets: unknown[];
    a2a_targets: unknown[];
  };
  return { wire, getGatewayCustomKeys, materialiser };
}

answerDnsFrom();

describe("the configuration of a project's managed model key", () => {
  describe("when the project has its own provider, a budget and an agent", () => {
    // supports: "A LangWatch models key carries no provider keys or agent targets"
    it("gives a customer's own key in that project all three", async () => {
      const { wire } = await bundleInReachingProject(keyOf({ id: "vk-customer", purpose: "USER" }));

      expect(wire.providers).toHaveLength(1);
      expect(wire.budgets).toHaveLength(1);
      expect(wire.a2a_targets).toHaveLength(1);
    });

    /** @scenario "A LangWatch models key carries no provider keys or agent targets" */
    it("gives the managed model key the hosted models and none of them", async () => {
      const { wire, getGatewayCustomKeys } = await bundleInReachingProject(
        keyOf({ id: "lwm_project-1", purpose: "LANGWATCH_MODELS" }),
      );

      expect(wire.hosted_models).toHaveLength(4);
      expect(wire.providers).toEqual([]);
      expect(wire.fallback.chain).toEqual([]);
      expect(wire.a2a_targets).toEqual([]);
      expect(getGatewayCustomKeys).not.toHaveBeenCalled();
    });

    /** @scenario "The project's gateway budgets stop LangWatch models calls" */
    it("keeps the project's blocking budget on the managed model key, so the gateway can refuse a spent one", async () => {
      const managed = {
        ...keyOf({ id: "lwm_project-1", purpose: "LANGWATCH_MODELS" }),
        traceProjectId: "project-1",
      };

      const { wire } = await bundleInReachingProject(managed, { budgetOn: "project" });

      expect(wire.budgets).toEqual([
        expect.objectContaining({
          id: "b_project",
          scope: "project",
          scope_id: "project-1",
          limit_micro_usd: 100_000_000,
          on_breach: "block",
        }),
      ]);
    });
  });

  describe("when the key is the project's LangWatch models key", () => {
    // supports: "A full-access LangWatch key is accepted for the LangWatch models"
    it("lists the offered LangWatch models under the Go names, a 0 price sent as 0", async () => {
      const wire = await bundleFor(keyOf({ id: "lwm_project-1", purpose: "LANGWATCH_MODELS" }));

      expect(wire.hosted_models).toEqual([
        {
          id: "langwatch/instant-preview",
          aliases: ["langwatch/instant-evals"],
          owned_by: "langwatch",
          pricing: {
            input_per_1m_tokens_usd: 0.0546,
            output_per_1m_tokens_usd: 0,
            is_average: false,
          },
        },
        {
          id: "langwatch/evals-preview",
          aliases: [],
          owned_by: "langwatch",
          pricing: {
            input_per_1m_tokens_usd: EVALS_USD_UNDER_8K,
            output_per_1m_tokens_usd: 0,
            is_average: true,
            tiers: [
              {
                below_input_tokens: 8000,
                input_per_1m_tokens_usd: EVALS_USD_UNDER_8K,
                pricing_version: EVALS_PRICING_VERSION,
              },
              {
                input_per_1m_tokens_usd: EVALS_USD_FROM_8K,
                pricing_version: EVALS_PRICING_VERSION,
              },
            ],
          },
        },
        {
          id: "langwatch/judge-preview",
          aliases: [],
          owned_by: "langwatch",
          pricing: {
            input_per_1m_tokens_usd: JUDGE_USD_UNDER_8K,
            output_per_1m_tokens_usd: 0,
            is_average: true,
            tiers: [
              {
                below_input_tokens: 8000,
                input_per_1m_tokens_usd: JUDGE_USD_UNDER_8K,
                pricing_version: JUDGE_PRICING_VERSION,
              },
              {
                input_per_1m_tokens_usd: JUDGE_USD_FROM_8K,
                pricing_version: JUDGE_PRICING_VERSION,
              },
            ],
          },
        },
        {
          id: "langwatch/pii-redaction-1",
          aliases: [],
          owned_by: "langwatch",
          pricing: { per_1m_characters_usd: 0.5, is_average: false },
        },
      ]);
    });
  });

  describe("when the config version of the managed model key is read", () => {
    // supports: "The model list shows the LangWatch models a LangWatch key can call,
    // with their prices"
    it("folds in the served hosted models, so a changed list or price moves it", async () => {
      const managed = keyOf({ id: "lwm_project-1", purpose: "LANGWATCH_MODELS" });
      const served = { hosted_models: (await bundleFor(managed)).hosted_models };
      const digest = createHash("sha256").update(JSON.stringify(served)).digest("hex").slice(0, 16);

      const managedToken = await bareMaterialiser().versionToken(managed);
      const customerToken = await bareMaterialiser().versionToken({
        ...managed,
        id: "vk-customer",
      });

      expect(managedToken).toBe(`${customerToken}.${digest}`);
    });
  });

  describe("when the key is a customer's own key", () => {
    it("carries no hosted_models", async () => {
      const wire = await bundleFor(keyOf({ id: "vk-customer", purpose: "USER" }));

      expect(wire).not.toHaveProperty("hosted_models");
    });
  });
});

/** A customer's key in project-1 with LangWatch models switched on and a trace project. */
function optedInKey({ traceProjectId }: { traceProjectId: string | null }): VirtualKeyWithScopes {
  return {
    ...keyOf({ id: "vk-customer", purpose: "USER" }),
    traceProjectId,
    config: { langwatchModels: true },
  };
}

describe("the configuration of a customer's key with LangWatch models switched on", () => {
  describe("when its scopes reach its trace project", () => {
    /** @scenario "Switching LangWatch models on keeps the key's providers and adds the LangWatch models" */
    it("lists the LangWatch models except PII beside its own provider, for that project", async () => {
      const { wire } = await bundleInReachingProject(optedInKey({ traceProjectId: "project-1" }));
      const served = (wire.hosted_models ?? []) as { id: string }[];

      expect(served.map((model) => model.id)).toEqual([
        "langwatch/instant-preview",
        "langwatch/evals-preview",
      ]);
      expect(wire.providers).toHaveLength(1);
      expect((wire as { project_id?: unknown }).project_id).toBe("project-1");
    });

    /** @scenario "A changed LangWatch model price moves a switched-on key's config version" */
    it("folds the served LangWatch models into its config version", async () => {
      const key = optedInKey({ traceProjectId: "project-1" });
      const { wire, materialiser } = await bundleInReachingProject(key);
      const served = { hosted_models: wire.hosted_models };
      const digest = createHash("sha256").update(JSON.stringify(served)).digest("hex").slice(0, 16);

      const token = await materialiser.versionToken(key);

      expect(token.endsWith(`.${digest}`)).toBe(true);
    });
  });

  describe("when its scopes do not reach its trace project", () => {
    /** @scenario "A key whose scopes do not reach its trace project is offered no LangWatch models" */
    it("lists no LangWatch model", async () => {
      const { wire } = await bundleInReachingProject(optedInKey({ traceProjectId: "project-2" }));

      expect(wire).not.toHaveProperty("hosted_models");
    });
  });

  describe("when it has no trace project", () => {
    // supports: "A key whose scopes do not reach its trace project is offered no LangWatch models"
    it("lists no LangWatch model", async () => {
      const { wire } = await bundleInReachingProject(optedInKey({ traceProjectId: null }));

      expect(wire).not.toHaveProperty("hosted_models");
    });
  });
});

/** A licence organisation's hidden home, whose managed key's stored services are given. */
async function licenceKeyBundle({ services }: { services: string[] }) {
  class LicensedOrganization extends ProjectWithoutProviders {
    async findManagedKeyConnectServices(): Promise<string[]> {
      return services;
    }
  }
  const projects = createApiFixture<ProjectApi>({
    listNamesByIds: async () => [],
    findTraceDestination: async (projectId) => ({
      id: projectId,
      teamId: "team-home",
      archivedAt: null,
      kind: "internal_governance",
    }),
  });
  const platformProviders = createApiFixture<ModelProviderApi>({
    platformProviderChain: async () => [],
  });
  const repository = new LicensedOrganization();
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
  const key: VirtualKeyWithScopes = {
    ...keyOf({ id: "vk-connect-licence-1", purpose: "CONNECT" }),
    traceProjectId: "home-project",
    scopes: [{ scopeType: "ORGANIZATION", scopeId: "org-1" }],
  };
  const wire = JSON.parse(JSON.stringify(await materialiser.materialise(key))) as {
    hosted_models?: { id: string }[];
  };
  return { wire, versionToken: () => materialiser.versionToken(key) };
}

describe("the configuration of a licence's managed key (ADR-271)", () => {
  describe("when its licence is entitled to managed models", () => {
    /** @scenario "An entitled licence key serves Instant, Evals and Judge" */
    it("lists Instant, Evals and Judge, and no PII Redaction model", async () => {
      const { wire } = await licenceKeyBundle({ services: ["managed_models"] });

      expect(wire.hosted_models?.map((model) => model.id)).toEqual([
        "langwatch/instant-preview",
        "langwatch/evals-preview",
        "langwatch/judge-preview",
      ]);
    });

    it("moves the config version when the entitlement goes", async () => {
      const entitled = await licenceKeyBundle({ services: ["managed_models"] });
      const lapsed = await licenceKeyBundle({ services: ["instant_evals"] });

      expect(await entitled.versionToken()).not.toEqual(await lapsed.versionToken());
    });
  });

  describe("when its licence lacks the entitlement", () => {
    it("lists no LangWatch model", async () => {
      const { wire } = await licenceKeyBundle({ services: ["instant_evals"] });

      expect(wire).not.toHaveProperty("hosted_models");
    });
  });
});
