/**
 * The REST surface and the materialiser over the real application on its memory twins, shared by
 * the provider credential scenarios.
 */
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
import { expect } from "vitest";
import { z } from "zod";

import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import { GatewayModule } from "../../app/gateway.app.ts";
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

export const ORGANIZATION_ID = "org_1";
export const OWN_PROJECT = "project_1";
const PROJECT_TEAMS = new Map([[OWN_PROJECT, "team_1"]]);
export const PROJECT_SECRET = "sk-project-openai-secret";
export const CUSTOMER_SECRET = "sk-ant-customer-own-secret";
export const REPLACED_SECRET = "sk-ant-customer-replaced-secret";
const AT = Temporal.Instant.from("2026-12-01T00:00:00Z");

export const projectProvider: ModelProvider & {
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

export const anthropicCredential = (apiKey: string) => ({
  kind: "anthropic",
  api_key: apiKey,
  models: ["claude-sonnet-4-5"],
});

/** The key the product mints for one of its customers, with that customer's own credential. */
export async function createKeyWithCredential(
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

/** The real application on memory twins; `deny` takes a permission away from the calling key. */
export async function mounted() {
  const denied = new Set<string>();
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
        hasApiKeyPermission: async ({ permission }) => !denied.has(permission),
        passesOwnerOnlyRule: async () => true,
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
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
      billing: createApiFixture({}),
      retention: createApiFixture({}),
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
      configSealingPublicKey: void 0,
      internalStrict: false,
      modelsOrgRpm: 0,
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
      privateEndpointBindingsForOrganization: async () => [],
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
  const deny = (permission: string) => void denied.add(permission);
  return { call, repositories, store, auditRows, bundleOf, materialiser, deny };
}
