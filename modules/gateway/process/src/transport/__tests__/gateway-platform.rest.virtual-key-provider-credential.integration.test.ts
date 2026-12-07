import { ProjectMissingCredentialsError } from "@langwatch/api";
import type { ApiKey, ApiKeyApi } from "@langwatch/api-key-contract";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  type IdempotentRunner,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GatewayVirtualKeyCaller, ModelProvider } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import { GatewayModule } from "../../app/gateway.app.ts";
/**
 * A virtual key's own provider credential over the real application on its memory twins: the
 * REST surface writes and reads it, the materialiser builds the gateway bundle from the same rows.
 * @vitest-environment node
 * @see modules/gateway/specs/gateway-virtual-key-provider-credential.feature
 */
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayConfigAssemblyService } from "../../services/gateway-config-assembly.service.ts";
import { GatewayConfigMaterialiserService } from "../../services/gateway-config-materialisation.service.ts";
import { GatewayScopeResolutionService } from "../../services/gateway-scope-resolution.service.ts";
import {
  gatewayKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
  gatewayVirtualKeyCaller,
} from "../gateway-platform.rest.ts";

const ORGANIZATION_ID = "org_1";
const OWN_PROJECT = "project_1";
const PROJECT_TEAMS = new Map([[OWN_PROJECT, "team_1"]]);
const PROJECT_SECRET = "sk-project-openai-secret";
const CUSTOMER_SECRET = "sk-ant-customer-own-secret";
const REPLACED_SECRET = "sk-ant-customer-replaced-secret";
const AT = Temporal.Instant.from("2026-12-01T00:00:00Z");

const projectProvider: ModelProvider & {
  scopes: { scopeType: "PROJECT"; scopeId: string }[];
} = {
  id: "mp_project_openai",
  organizationId: ORGANIZATION_ID,
  name: "Project OpenAI",
  provider: "openai",
  routingHandle: null,
  enabled: true,
  customKeys: null,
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
  scopes: [{ scopeType: "PROJECT", scopeId: OWN_PROJECT }],
};

const secrets = new ScopedSecrets(async (handle, build) =>
  build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? "test-virtual-key-pepper" : undefined),
);

const keyWire = z.looseObject({
  id: z.string(),
  provider_credential: z
    .object({
      kind: z.string(),
      base_url: z.string().nullable(),
      models: z.array(z.string()).nullable(),
      updated_at: z.string(),
    })
    .nullable(),
});
const wire = z.looseObject({
  secret: z.string().optional(),
  virtual_key: keyWire.optional(),
  data: z.array(keyWire).optional(),
});

const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

const anthropicCredential = (apiKey: string) => ({
  kind: "anthropic",
  api_key: apiKey,
  models: ["claude-sonnet-4-5"],
});

/** The key the product mints for one of its customers, with that customer's own credential. */
async function createKeyWithCredential(
  call: Awaited<ReturnType<typeof mounted>>["call"],
  extra: Record<string, unknown> = {},
) {
  const created = await call("POST", "/virtual-keys", {
    body: {
      name: "customer-agent",
      scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
      provider_credential: anthropicCredential(CUSTOMER_SECRET),
      ...extra,
    },
  });
  expect(created.status).toBe(201);
  return { created, id: created.body.virtual_key?.id ?? "" };
}

async function mounted() {
  const store = MemoryGatewayStore.create({
    teams: [{ id: "team_1", organizationId: ORGANIZATION_ID, name: "Platform", slug: "platform" }],
    modelProviders: [projectProvider],
  });
  const auditRows: unknown[] = [];
  const { repositories } = new MemoryGatewayRepositories(store);
  const identity = (id: string) => {
    const teamId = PROJECT_TEAMS.get(id);
    return teamId === undefined
      ? null
      : {
          id,
          name: id,
          slug: id,
          teamId,
          organizationId: ORGANIZATION_ID,
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        };
  };
  const app = await GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
        hasApiKeyPermission: async () => true,
      }),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: async () => ORGANIZATION_ID,
        findIdentity: async (id) => identity(id),
        listIdsByOrganization: async () => [...PROJECT_TEAMS.keys()],
        listTraceDestinations: async (projectIds) =>
          projectIds.map((id) => ({
            id,
            teamId: PROJECT_TEAMS.get(id) ?? "",
            archivedAt: null,
            kind: "application",
          })),
        findTraceDestination: async (id) => {
          const teamId = PROJECT_TEAMS.get(id);
          return teamId ? { id, teamId, archivedAt: null, kind: "application" } : null;
        },
        resolveTraceDestination: async ({ projectScopeIds, traceProjectId }) => {
          const id = traceProjectId ?? (projectScopeIds.length === 1 ? projectScopeIds[0] : null);
          const teamId = id === null || id === undefined ? undefined : PROJECT_TEAMS.get(id);
          return id && teamId
            ? {
                outcome: "resolved",
                project: { id, teamId, archivedAt: null, kind: "application" },
              }
            : { outcome: "no_destination" };
        },
      }),
      evaluators: createApiFixture({}),
      evaluations: createApiFixture({}),
      monitors: createApiFixture({}),
      organizations: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture({}),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture<ApiKeyApi>({
        findById: async ({ id }) =>
          id === "api_key_1" ? ({ id, userId: null, lineageUserId: "user_alice" } as ApiKey) : null,
      }),
      licensing: createApiFixture({}),
    },
    repositories,
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: "https://app.acme.example",
      baseUrl: void 0,
      publicUrl: void 0,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
    },
    resources: new ResourceScope(),
    secrets,
  });
  const caller: GatewayVirtualKeyCaller = {
    kind: "apiKey",
    apiKeyId: "api_key_1",
    userId: "user_1",
    organizationId: ORGANIZATION_ID,
    resolvedProject: { id: OWN_PROJECT, teamId: "team_1" },
  };
  const door = ({ request }: { request: Request }) => {
    if (!request.headers.get("Authorization")) throw new ProjectMissingCredentialsError();
    return {
      actor: { type: "api_key" as const, id: "gateway-key" },
      scope: { tier: "organization" as const, id: ORGANIZATION_ID },
    };
  };
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: (row: unknown) => void auditRows.push(row) },
    identity: { authenticate: door, identify: door },
    doors: { api_key: { authenticate: door, identify: door } },
    idempotency: passthroughIdempotency,
  });
  const hono = runtime.mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayRestCredential, () => ({ kind: "legacyProjectKey" as const })),
      bindMiddlewareContext(gatewayKeyCaller, () => caller),
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => caller),
    ],
  });
  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; anonymous?: boolean } = {},
  ) => {
    const response = await hono.request(`/api/gateway/v1${path}`, {
      method,
      headers: {
        ...(init.anonymous ? {} : { Authorization: "Bearer sk-lw-test" }),
        "Content-Type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await response.text();
    return { status: response.status, text, body: wire.parse(JSON.parse(text)) };
  };
  const projectsForBundle = createApiFixture<ProjectApi>({
    listNamesByIds: async () => [],
    findTraceDestination: async (id) =>
      PROJECT_TEAMS.has(id)
        ? { id, teamId: "team_1", archivedAt: null, kind: "application" }
        : null,
    listIdsByOrganization: async () => [...PROJECT_TEAMS.keys()],
  });
  const assemblyPlatform = createApiFixture<ModelProviderApi>({
    platformProviderChain: async () => [],
  });
  const materialiser = GatewayConfigMaterialiserService.create({
    scopeResolution: GatewayScopeResolutionService.create({
      repository: repositories.scopeResolution,
      platformProviders: assemblyPlatform,
      projects: projectsForBundle,
    }),
    projects: projectsForBundle,
    chRepo: null,
    budgetDecisions: memoryGatewayService({ store, projects: projectsForBundle }).service,
    modelProviders: createApiFixture<ModelProviderApi>({
      getGatewayCustomKeys: async ({ modelProviderId }) => {
        if (modelProviderId !== projectProvider.id) throw new Error("unknown provider row");
        return {
          id: projectProvider.id,
          provider: projectProvider.provider,
          organizationId: ORGANIZATION_ID,
          customKeys: { OPENAI_API_KEY: PROJECT_SECRET },
        };
      },
      getGatewayKeysEpoch: () => "",
    }),
    assembly: GatewayConfigAssemblyService.create({
      repository: repositories.scopeResolution,
      platformProviders: assemblyPlatform,
      projects: projectsForBundle,
    }),
    ownCredentials: repositories.virtualKeys,
  });
  const bundleOf = async (id: string) => {
    const key = await repositories.virtualKeys.findById({ id, organizationId: ORGANIZATION_ID });
    if (!key) throw new Error(`no key ${id}`);
    return materialiser.materialise(key);
  };
  return { call, repositories, store, auditRows, bundleOf };
}

describe("a virtual key's own provider credential", () => {
  describe("when a key is created with one", () => {
    /** @scenario Creating a key with its own credential never returns the secret */
    it("answers the kind and models on create, get and list, and never the secret", async () => {
      const { call, store, auditRows } = await mounted();

      const { created, id } = await createKeyWithCredential(call);
      const read = await call("GET", `/virtual-keys/${id}`);
      const listed = await call("GET", "/virtual-keys");

      expect(created.body.virtual_key?.provider_credential).toMatchObject({
        kind: "anthropic",
        base_url: null,
        models: ["claude-sonnet-4-5"],
      });
      expect(read.body.virtual_key?.provider_credential?.kind).toBe("anthropic");
      expect(listed.body.data?.[0]?.provider_credential?.kind).toBe("anthropic");
      for (const answer of [created.text, read.text, listed.text]) {
        expect(answer).not.toContain(CUSTOMER_SECRET);
      }
      expect(JSON.stringify(auditRows)).not.toContain(CUSTOMER_SECRET);
      expect(
        JSON.stringify(store.auditEntries, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
      ).not.toContain(CUSTOMER_SECRET);
    });
  });

  describe("when the gateway asks for the configuration of a key with its own credential", () => {
    /** @scenario A key with its own credential routes only to it */
    it("ships that credential as the only provider, without the project's", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call);

      const bundle = await bundleOf(id);

      expect(bundle.providers).toHaveLength(1);
      expect(bundle.providers[0]).toMatchObject({
        id: `vkcred_${id}`,
        type: "anthropic",
        handle: "anthropic",
        credentials: { api_key: CUSTOMER_SECRET },
        models: ["claude-sonnet-4-5"],
      });
      expect(bundle.models_allowed).toEqual(["claude-sonnet-4-5"]);
      expect(JSON.stringify(bundle)).not.toContain(projectProvider.id);
      expect(JSON.stringify(bundle)).not.toContain(PROJECT_SECRET);
    });

    /** @scenario A key's own credential is addressed by its kind */
    it("ships an OpenRouter credential as an OpenAI-compatible endpoint addressed by its kind", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        provider_credential: { kind: "openrouter", api_key: CUSTOMER_SECRET },
      });

      const bundle = await bundleOf(id);

      expect(bundle.providers).toHaveLength(1);
      expect(bundle.providers[0]).toMatchObject({ type: "custom", handle: "openrouter" });
      expect(JSON.stringify(bundle.providers[0])).toContain("https://openrouter.ai/api/v1");
      expect(JSON.stringify(bundle.providers[0])).toContain(CUSTOMER_SECRET);
    });
  });

  describe("when a second key in the same project has no credential of its own", () => {
    /** @scenario Another key in the same project never reaches a key's own credential */
    it("routes the second key to the project's provider and never to the first key's credential", async () => {
      const { call, bundleOf } = await mounted();
      const { id: ownId } = await createKeyWithCredential(call);
      const other = await call("POST", "/virtual-keys", {
        body: {
          name: "another-agent",
          scopes: [{ scope_type: "project", scope_id: OWN_PROJECT }],
          routing_mode: "fallback_all",
        },
      });

      const bundle = await bundleOf(other.body.virtual_key?.id ?? "");

      expect(bundle.providers.map((slot) => slot.id)).toEqual([projectProvider.id]);
      expect(bundle.providers[0]?.credentials).toEqual({ api_key: PROJECT_SECRET });
      expect(JSON.stringify(bundle)).not.toContain(CUSTOMER_SECRET);
      expect(JSON.stringify(bundle)).not.toContain(ownId);
    });
  });

  describe("when the credential is replaced", () => {
    /** @scenario Replacing the credential keeps the key, its budget and its spend */
    it("keeps the key id and its blocking budget, and ships only the new secret", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, {
        budget: { limit_usd: "5", window: "month", on_breach: "block" },
      });
      const budgetBefore = (await bundleOf(id)).budgets;

      const replaced = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: anthropicCredential(REPLACED_SECRET) },
      });
      const bundle = await bundleOf(id);

      expect(replaced.status).toBe(200);
      expect(replaced.body.virtual_key?.id).toBe(id);
      expect(replaced.text).not.toContain(REPLACED_SECRET);
      expect(budgetBefore).toHaveLength(1);
      expect(bundle.budgets).toEqual(budgetBefore);
      expect(bundle.budgets[0]).toMatchObject({ on_breach: "block" });
      expect(bundle.providers[0]?.credentials).toEqual({ api_key: REPLACED_SECRET });
      expect(JSON.stringify(bundle)).not.toContain(CUSTOMER_SECRET);
    });
  });

  describe("when the key is updated", () => {
    /** @scenario Clearing the credential is explicit */
    it("keeps the credential when the update names none, and clears it on null", async () => {
      const { call, bundleOf } = await mounted();
      const { id } = await createKeyWithCredential(call, { routing_mode: "fallback_all" });

      const renamed = await call("PATCH", `/virtual-keys/${id}`, { body: { name: "renamed" } });
      const kept = await bundleOf(id);
      const cleared = await call("PATCH", `/virtual-keys/${id}`, {
        body: { provider_credential: null },
      });
      const afterClear = await bundleOf(id);

      expect(renamed.body.virtual_key?.provider_credential?.kind).toBe("anthropic");
      expect(kept.providers.map((slot) => slot.id)).toEqual([`vkcred_${id}`]);
      expect(cleared.body.virtual_key?.provider_credential).toBeNull();
      expect(afterClear.providers.map((slot) => slot.id)).toEqual([projectProvider.id]);
      expect(JSON.stringify(afterClear)).not.toContain(CUSTOMER_SECRET);
    });
  });
});
