import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  type IdempotentRunner,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GatewayApi, GatewayVirtualKeyCaller } from "@langwatch/gateway-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { memoryVirtualKeySeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { GatewayModule } from "../../app/gateway.app.ts";
/**
 * A key's spend read over REST on the real application and its memory twins, with the trace
 * module answering from the traces it holds: the route and the keys table take one figure, and
 * another member's personal key answers as one that does not exist.
 * @vitest-environment node
 * @see specs/ai-gateway/public-rest-api.feature
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import {
  gatewayKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
  gatewayVirtualKeyCaller,
} from "../gateway-platform.rest.ts";

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "project_1";
const KEY_ID = "vk_demo";
const VIRTUAL_KEY_ATTRIBUTE = "langwatch.virtual_key_id";
const OWNER = "usr_owner";
/** The only API key holding virtualKeys:viewOtherPersonal at the organization. */
const GRANTED_API_KEY = "ak_granted";
/** The only member holding virtualKeys:viewOtherPersonal at the organization. */
const GRANTED_MEMBER = "usr_granted";

/** The project's own credential, which acts for no one: the caller unless a scenario names one. */
const PROJECT_CALLER: GatewayVirtualKeyCaller = { kind: "project", projectId: PROJECT_ID };

/** An API key acting for `userId`, or for no one. */
function apiKeyCaller({
  apiKeyId,
  userId,
}: {
  apiKeyId: string;
  userId: string | null;
}): GatewayVirtualKeyCaller {
  return { kind: "apiKey", apiKeyId, userId, organizationId: ORGANIZATION_ID };
}

/** A project-bound access token: its person, inside the one project it is bound to. */
function accessTokenCaller({ userId }: { userId: string }): GatewayVirtualKeyCaller {
  return {
    kind: "cliAccessToken",
    userId,
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    teamId: "team_1",
  };
}

/** An error body without the per-request trace ids, so two answers compare on what they say. */
function withoutTraceIds(body: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(z.record(z.string(), z.unknown()).parse(body)).filter(
      ([key]) => key !== "traceId" && key !== "spanId",
    ),
  );
}

const secrets = new ScopedSecrets(async (handle, build) =>
  build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? "test-virtual-key-pepper" : undefined),
);

const wire = z.looseObject({
  virtual_key_id: z.string(),
  spent_usd: z.string(),
  requests: z.number(),
});

const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

/** The traces in trace_summaries per project: each costs what it costs and carries the key id. */
function traceSummaries(costsByProject: Record<string, string[]>) {
  const findSpendByProjectAndValue = vi.fn<TraceApi["findSpendByProjectAndValue"]>(
    async ({ projectIds, valueKey }) => {
      if (valueKey !== VIRTUAL_KEY_ATTRIBUTE) return [];
      return projectIds.flatMap((projectId) => {
        const costs = costsByProject[projectId] ?? [];
        if (costs.length === 0) return [];
        const cents = costs.reduce((sum, cost) => sum + Math.round(Number(cost) * 100), 0);
        const spentUsd = (cents / 100).toString();
        return [
          { projectId, value: KEY_ID, spentUsd, requests: costs.length, lastOccurredAtMs: 0 },
        ];
      });
    },
  );
  return { findSpendByProjectAndValue };
}

async function mountedSpendRead({
  costsByProject,
  projectIds = [PROJECT_ID],
  caller = PROJECT_CALLER,
  principalUserId = null,
}: {
  costsByProject: Record<string, string[]>;
  projectIds?: string[];
  caller?: GatewayVirtualKeyCaller;
  /** The member the key is personal to; a shared key when null. */
  principalUserId?: string | null;
}) {
  const { findSpendByProjectAndValue } = traceSummaries(costsByProject);
  const store = MemoryGatewayStore.create({
    teams: [{ id: "team_1", organizationId: ORGANIZATION_ID, name: "Platform", slug: "platform" }],
  });
  const { repositories } = new MemoryGatewayRepositories(store);
  await repositories.virtualKeys.create({
    ...memoryVirtualKeySeed({ id: KEY_ID, name: "demo", organizationId: ORGANIZATION_ID }),
    ...(principalUserId ? { principalUserId, createdById: principalUserId } : {}),
  });
  const real = await GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture<AuthzApi>({
        hasPermission: async ({
          userId,
          permission,
          organizationId,
        }: {
          userId: string;
          permission: string;
          organizationId?: string;
        }) =>
          userId === GRANTED_MEMBER &&
          permission === "virtualKeys:viewOtherPersonal" &&
          organizationId === ORGANIZATION_ID,
        hasApiKeyPermission: async ({ apiKeyId, scope, permission }) =>
          apiKeyId === GRANTED_API_KEY &&
          scope.type === "org" &&
          scope.id === ORGANIZATION_ID &&
          permission === "virtualKeys:viewOtherPersonal",
      }),
      projects: createApiFixture<ProjectApi>({
        listIdsByOrganization: async () => projectIds,
      }),
      evaluators: createApiFixture({}),
      evaluations: createApiFixture({}),
      monitors: createApiFixture({}),
      organizations: createApiFixture<OrganizationApi>({
        getMember: async ({ organizationId, userId }) => ({
          userId,
          organizationId,
          role: "ADMIN",
          disabledAt: null,
          createdAt: nowInstant(),
          updatedAt: nowInstant(),
          user: { id: userId, name: null, email: null },
          teams: [],
        }),
        findMemberTeamIds: async () => [],
      }),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture<TraceApi>({ findSpendByProjectAndValue }),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture({}),
      licensing: createApiFixture({}),
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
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
      configSealingPublicKey: undefined,
      internalStrict: false,
    },
    resources: new ResourceScope(),
    secrets,
  });
  const app = createApiFixture<GatewayApi>({
    getVirtualKeyCaller: async () => ({
      organizationId: ORGANIZATION_ID,
      actor: { kind: "legacyProjectKey" },
      actorUserId: "svc_project_1",
      projectId: PROJECT_ID,
      requestedBy: { apiKeyId: null, userId: null },
    }),
    getVirtualKeyForCaller: async ({ id }) =>
      real.getExistingVirtualKey({ organizationId: ORGANIZATION_ID, id }),
    getVirtualKeySpend: (input) => real.getVirtualKeySpend(input),
  });
  const door = ({ request }: { request: Request }) => {
    void request;
    return {
      actor: { type: "api_key" as const, id: "gateway-key" },
      scope: { tier: "organization" as const, id: ORGANIZATION_ID },
    };
  };
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: { authenticate: door, identify: door },
    doors: { api_key: { authenticate: door, identify: door } },
    idempotency: passthroughIdempotency,
  });
  const hono = runtime.mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayRestCredential, () => ({ kind: "legacyProjectKey" as const })),
      bindMiddlewareContext(gatewayKeyCaller, () => ({
        kind: "project" as const,
        projectId: PROJECT_ID,
      })),
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => caller),
    ],
  });
  const readSpendAnswer = async ({ id = KEY_ID }: { id?: string } = {}) => {
    const response = await hono.request(`/api/gateway/v1/virtual-keys/${id}/spend`, {
      headers: { Authorization: "Bearer sk-lw-test" },
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const readSpend = async () => {
    const { status, body } = await readSpendAnswer();
    return { status, body: wire.parse(body) };
  };
  return { readSpend, readSpendAnswer, real, findSpendByProjectAndValue };
}

describe("given two traces for the key in trace_summaries costing 0.75 and 0.50", () => {
  /** @scenario Key spend over REST reads the same trace_summaries the UI reads */
  it("answers their sum and count, the figure the keys table shows for the same key", async () => {
    const { readSpend, real, findSpendByProjectAndValue } = await mountedSpendRead({
      costsByProject: { [PROJECT_ID]: ["0.75", "0.50"] },
    });

    const answer = await readSpend();
    const keysTable = await real.listVirtualKeySpendThisMonth({
      organizationId: ORGANIZATION_ID,
      userId: "admin_1",
    });

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ virtual_key_id: KEY_ID, spent_usd: "1.25", requests: 2 });
    expect(findSpendByProjectAndValue).toHaveBeenCalledWith(
      expect.objectContaining({ projectIds: [PROJECT_ID], valueKey: VIRTUAL_KEY_ATTRIBUTE }),
    );
    expect(keysTable).toEqual([
      expect.objectContaining({ virtualKeyId: KEY_ID, spentUsd: "1.25", requests: 2 }),
    ]);
  });
});

describe("given an organization with 400 projects and the key's traces in two of them", () => {
  const projectIds = Array.from({ length: 400 }, (_, index) => `project_${index}`);

  /** @scenario "A key's spend is read in one statement however many projects the organization has" */
  it("answers their sum from one trace read over every project", async () => {
    const { readSpend, findSpendByProjectAndValue } = await mountedSpendRead({
      projectIds,
      costsByProject: { project_7: ["0.75"], project_391: ["0.50"] },
    });

    const answer = await readSpend();

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ virtual_key_id: KEY_ID, spent_usd: "1.25", requests: 2 });
    expect(findSpendByProjectAndValue).toHaveBeenCalledOnce();
    expect(findSpendByProjectAndValue).toHaveBeenCalledWith(
      expect.objectContaining({ projectIds, valueKey: VIRTUAL_KEY_ATTRIBUTE }),
    );
  });
});

describe("given another member's personal key with spend this month", () => {
  const costsByProject = { [PROJECT_ID]: ["0.75", "0.50"] };

  /** @scenario "A key's spend over REST answers another member's personal key exactly as a key that does not exist" */
  it("answers a key acting for another member, a project key and a key acting for no one as not found", async () => {
    const callers = [
      apiKeyCaller({ apiKeyId: "ak_viewer", userId: "usr_viewer" }),
      PROJECT_CALLER,
      apiKeyCaller({ apiKeyId: "ak_service", userId: null }),
    ];

    for (const caller of callers) {
      const { readSpendAnswer, findSpendByProjectAndValue } = await mountedSpendRead({
        costsByProject,
        caller,
        principalUserId: OWNER,
      });

      const answer = await readSpendAnswer();

      expect(answer).toMatchObject({ status: 404, body: { code: "virtual_key_not_found" } });
      expect(findSpendByProjectAndValue).not.toHaveBeenCalled();
    }
  });

  /** @scenario "A key's spend over REST answers another member's personal key exactly as a key that does not exist" */
  it("answers its spend to a key acting for its owner, or holding the permission at the organization", async () => {
    const callers = [
      apiKeyCaller({ apiKeyId: "ak_owner", userId: OWNER }),
      apiKeyCaller({ apiKeyId: GRANTED_API_KEY, userId: null }),
    ];

    for (const caller of callers) {
      const { readSpend } = await mountedSpendRead({
        costsByProject,
        caller,
        principalUserId: OWNER,
      });

      const answer = await readSpend();

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({ virtual_key_id: KEY_ID, spent_usd: "1.25", requests: 2 });
    }
  });

  /** @scenario "A key's spend over REST answers another member's personal key exactly as a key that does not exist" */
  it("answers a project-bound access token of another member exactly as a key id that does not exist", async () => {
    const { readSpendAnswer, findSpendByProjectAndValue } = await mountedSpendRead({
      costsByProject,
      caller: accessTokenCaller({ userId: "usr_viewer" }),
      principalUserId: OWNER,
    });

    const answer = await readSpendAnswer();
    const unknown = await readSpendAnswer({ id: "vk_does_not_exist" });

    expect(answer).toMatchObject({ status: 404, body: { code: "virtual_key_not_found" } });
    expect(answer.status).toBe(unknown.status);
    expect(withoutTraceIds(answer.body)).toEqual(withoutTraceIds(unknown.body));
    expect(findSpendByProjectAndValue).not.toHaveBeenCalled();
  });

  /** @scenario "A key's spend over REST answers another member's personal key exactly as a key that does not exist" */
  it("answers a project-bound access token whose person holds the permission at the organization as not found", async () => {
    const { readSpendAnswer, findSpendByProjectAndValue } = await mountedSpendRead({
      costsByProject,
      caller: accessTokenCaller({ userId: GRANTED_MEMBER }),
      principalUserId: OWNER,
    });

    const answer = await readSpendAnswer();
    const unknown = await readSpendAnswer({ id: "vk_does_not_exist" });

    expect(answer).toMatchObject({ status: 404, body: { code: "virtual_key_not_found" } });
    expect(answer.status).toBe(unknown.status);
    expect(withoutTraceIds(answer.body)).toEqual(withoutTraceIds(unknown.body));
    expect(findSpendByProjectAndValue).not.toHaveBeenCalled();
  });

  /** @scenario "A key's spend over REST answers another member's personal key exactly as a key that does not exist" */
  it("answers its spend to a project-bound access token of its owner", async () => {
    const { readSpend } = await mountedSpendRead({
      costsByProject,
      caller: accessTokenCaller({ userId: OWNER }),
      principalUserId: OWNER,
    });

    const answer = await readSpend();

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ virtual_key_id: KEY_ID, spent_usd: "1.25", requests: 2 });
  });
});

describe("given a shared key with two traces costing 0.75 and 0.50", () => {
  /** @scenario "Key spend over REST reads the same trace_summaries the UI reads" */
  it("answers their sum and count to a project-bound access token", async () => {
    const { readSpend } = await mountedSpendRead({
      costsByProject: { [PROJECT_ID]: ["0.75", "0.50"] },
      caller: accessTokenCaller({ userId: "usr_viewer" }),
    });

    const answer = await readSpend();

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ virtual_key_id: KEY_ID, spent_usd: "1.25", requests: 2 });
  });
});
