/**
 * `/api/gateway/v1`, real declaration. Finding H12: a PROJECT-door family
 * resolves at the caller's project; by-id writes widen to the org first.
 * @see specs/security/resource-scope-permission-checks.feature
 */

import {
  canonicalErrorResponse,
  bindMiddlewareContext,
  createRestRuntime,
  type IdempotentRunner,
  type RestPermissionReach,
} from "@langwatch/api/rest";
import { PermissionDeniedError } from "@langwatch/authorization";
import {
  type GatewayApi,
  type GatewayKeyCaller,
  type GatewayVirtualKeyCaller,
  type GatewayBudgetResource,
  type GatewayBudgetWithSeats,
  type GatewayCacheRuleResource,
  type GatewayRequestCredential,
  type GatewayVirtualKeySnakeDto,
  VirtualKeyRevokedError,
} from "@langwatch/gateway-contract";
import { Prisma } from "@langwatch/prisma-client/generated";
// @vitest-environment node
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { virtualKeyRow } from "../../app/__tests__/gateway-virtual-key.fixture.ts";
import {
  gatewayKeyCaller,
  gatewayVirtualKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
} from "../gateway-platform.rest.ts";

const PROJECT_ID = "project_caller";
const ORGANIZATION_ID = "organization_1";

const scopedKey: GatewayRequestCredential = {
  kind: "apiKey",
  apiKeyId: "key_1",
  userId: "user_1",
  organizationId: ORGANIZATION_ID,
};

/** The fixture's caller: the credential stands as the actor, attributed as the composition does. */
const callerOf: Pick<GatewayApi, "actorForCredential" | "getVirtualKeyCaller"> = {
  actorForCredential: ({ projectId, credential }) => ({
    actor: credential,
    actorUserId: (credential.kind === "apiKey" ? credential.userId : null) ?? `svc_${projectId}`,
  }),
  getVirtualKeyCaller: async ({ caller }) => ({
    organizationId: ORGANIZATION_ID,
    actor: caller,
    actorUserId: caller.kind === "project" ? `svc_${caller.projectId}` : (caller.userId ?? "svc"),
    projectId: PROJECT_ID,
    requestedBy: {
      apiKeyId: caller.kind === "apiKey" ? caller.apiKeyId : null,
      userId: caller.kind === "project" ? null : caller.userId,
    },
  }),
};

function credentialContext(credential: GatewayRequestCredential = scopedKey) {
  return bindMiddlewareContext(gatewayRestCredential, () => credential);
}

const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

/** A minimal receipt ledger: the second call under the same key never reaches `handler`. */
function statefulIdempotency(): IdempotentRunner {
  const receipts = new Map<string, { status: number; serializedBody: string }>();
  return async ({ operation, scopeId, key, handler }) => {
    const receiptKey = `${operation}:${scopeId}:${key}`;
    const stored = key ? receipts.get(receiptKey) : undefined;
    if (stored)
      return { isReplayed: true, status: stored.status, serializedBody: stored.serializedBody };
    const response = await handler();
    if (key)
      receipts.set(receiptKey, {
        status: response.status,
        serializedBody: await response.clone().text(),
      });
    return { isReplayed: false, status: response.status, response };
  };
}

/** The key the key door resolves in these tests: an organization key naming no project. */
const ORGANIZATION_KEY_CALLER: GatewayKeyCaller = {
  kind: "apiKey",
  apiKeyId: "gateway-key",
  userId: "user_1",
  organizationId: ORGANIZATION_ID,
};

/** The key a virtual key route is called with in these tests: a scoped key naming its project. */
const PROJECT_KEY_CALLER: GatewayVirtualKeyCaller = {
  kind: "apiKey",
  apiKeyId: "key_1",
  userId: "user_1",
  organizationId: ORGANIZATION_ID,
  resolvedProject: { id: PROJECT_ID, teamId: "team_1" },
};

/** What the key door was asked for one request: the route's permission and its declared reach. */
type KeyDoorQuestion = Readonly<{
  permission: string;
  reach: RestPermissionReach["at"] | undefined;
}>;

type KeyDoorInput = { request: Request; permission: string; reach?: RestPermissionReach["at"] };

/** A key door that records each question and refuses a permission the test says the key lacks. */
function fakeKeyDoor({
  asked,
  keyHolds,
}: {
  asked: KeyDoorQuestion[];
  keyHolds: (permission: string) => boolean;
}) {
  const caller = () => ({
    actor: { type: "user" as const, id: "user_1" },
    scope: { tier: "organization" as const, id: ORGANIZATION_ID },
  });

  return {
    authenticate: ({ permission, reach }: KeyDoorInput) => {
      asked.push({ permission, reach });
      if (keyHolds(permission)) return caller();
      throw new PermissionDeniedError({
        permission,
        scope: { type: "organization", id: ORGANIZATION_ID },
        denialReason: "no-grant",
      });
    },
    identify: caller,
  };
}

/**
 * The family behind both of its doors: project-door routes see the caller's project,
 * key-door routes (virtual keys, organization-owned rows) the organization, and each
 * middleware context the declaration names is bound as the module provides it.
 */
function mountFamily({
  app,
  idempotency,
  keyCaller = ORGANIZATION_KEY_CALLER,
  virtualKeyCaller = PROJECT_KEY_CALLER,
  credential = scopedKey,
  asked = [],
  keyHolds = () => true,
}: {
  app: GatewayApi;
  idempotency: IdempotentRunner;
  keyCaller?: GatewayKeyCaller;
  virtualKeyCaller?: GatewayVirtualKeyCaller;
  credential?: GatewayRequestCredential;
  asked?: KeyDoorQuestion[];
  keyHolds?: (permission: string) => boolean;
}) {
  const projectDoor = () => ({
    actor: { type: "api_key" as const, id: "gateway-key" },
    scope: { tier: "project" as const, id: PROJECT_ID },
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: { authenticate: projectDoor, identify: projectDoor },
    doors: { api_key: fakeKeyDoor({ asked, keyHolds }) },
    idempotency,
  });

  return runtime.mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayKeyCaller, () => keyCaller),
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => virtualKeyCaller),
      credentialContext(credential),
    ],
  });
}

function mountGatewayPlatform(options: { allowedAtOrganization: readonly string[] }) {
  const probed: string[] = [];
  const asked: KeyDoorQuestion[] = [];
  const archiveBudget = vi.fn(async (): Promise<GatewayBudgetResource> => {
    throw new Error("the write must not run for a refused caller");
  });
  const updateCacheRule = vi.fn(async (): Promise<GatewayCacheRuleResource> => {
    throw new Error("the write must not run for a refused caller");
  });

  const refuseUnlessAllowed = (permission: string, organizationId: string) => {
    probed.push(`${permission}@${organizationId}`);
    if (options.allowedAtOrganization.includes(permission)) return;
    throw new PermissionDeniedError({
      permission,
      scope: { type: "organization", id: organizationId },
      denialReason: "no-grant",
    });
  };
  const app = createApiFixture<GatewayApi>({
    ...callerOf,
    organizationIdForProject: async () => ORGANIZATION_ID,
    actorForCredential: () => ({ actor: { kind: "legacyProjectKey" }, actorUserId: "svc" }),
    authorizeOrganizationWideOperation: async (input) =>
      refuseUnlessAllowed(input.permission, input.organizationId),
    getKeyCaller: async () => ({
      organizationId: ORGANIZATION_ID,
      actor: null,
      actorUserId: "user_1",
    }),
    assertBudgetOpensFor: async () => undefined,
    archiveBudget,
    updateCacheRule,
    groupMemberCounts: async () => new Map<string, number>(),
  });

  const hono = mountFamily({
    app,
    idempotency: passthroughIdempotency,
    asked,
    keyHolds: (permission) => options.allowedAtOrganization.includes(permission),
  });

  return {
    probed,
    asked,
    archiveBudget,
    updateCacheRule,
    archiveBudgetRequest: (id: string) =>
      hono.request(`/api/gateway/v1/budgets/${id}`, { method: "DELETE" }),
    updateCacheRuleRequest: (id: string) =>
      hono.request(`/api/gateway/v1/cache-rules/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priority: 10 }),
      }),
  };
}

describe("the gateway platform family's organization-wide writes", () => {
  describe("given a project-scoped credential with no organization grant", () => {
    /** @scenario An organization-wide gateway write is authorized at the organization */
    it("refuses to archive a budget, and archives nothing", async () => {
      const world = mountGatewayPlatform({ allowedAtOrganization: [] });

      const response = await world.archiveBudgetRequest("budget_of_sibling_project");

      expect(response.status).toBe(403);
      expect(world.asked).toEqual([{ permission: "gatewayBudgets:delete", reach: "organization" }]);
      expect(world.archiveBudget).not.toHaveBeenCalled();
    });

    /** @scenario An organization-wide gateway write is authorized at the organization */
    /** @scenario An organization-wide cache-rule write is authorized at the organization */
    it("refuses to change a cache rule, and leaves it unchanged", async () => {
      const world = mountGatewayPlatform({ allowedAtOrganization: [] });

      const response = await world.updateCacheRuleRequest("cache_rule_1");

      expect(response.status).toBe(403);
      expect(world.probed).toEqual([`gatewayCacheRules:update@${ORGANIZATION_ID}`]);
      expect(world.updateCacheRule).not.toHaveBeenCalled();
    });
  });

  describe("given a credential that holds the permission at the organization", () => {
    it("lets the write through to the application", async () => {
      const world = mountGatewayPlatform({ allowedAtOrganization: ["gatewayBudgets:delete"] });
      world.archiveBudget.mockResolvedValueOnce({
        id: "budget_1",
        organizationId: ORGANIZATION_ID,
        scopeId: "scope_1",
      } as GatewayBudgetResource);

      await world.archiveBudgetRequest("budget_1");

      expect(world.archiveBudget).toHaveBeenCalledWith(
        expect.objectContaining({ id: "budget_1", organizationId: ORGANIZATION_ID }),
      );
    });
  });
});

const IDEMPOTENCY_KEY = "idem_key_1234567890";

const virtualKeyDto: GatewayVirtualKeySnakeDto = {
  id: "vk_1",
  provider_credential: null,
  organization_id: ORGANIZATION_ID,
  name: "k",
  description: null,
  status: "active",
  purpose: "user",
  display_prefix: "lw_",
  principal_user_id: null,
  trace_project_id: null,
  trace_project_archived: false,
  external_id: null,
  metadata: {},
  scopes: [{ scope_type: "project", scope_id: PROJECT_ID }],
  routing_policy_id: null,
  routing_mode: "none",
  config: {},
  revision: "1",
  created_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-01T00:00:00.000Z",
  last_used_at: null,
  revoked_at: null,
  expires_at: null,
};

function budgetRow(overrides: Partial<GatewayBudgetWithSeats> = {}): GatewayBudgetWithSeats {
  const now: Instant = Temporal.Instant.from("2026-08-01T00:00:00.000Z");
  return {
    id: "bgt_1",
    organizationId: ORGANIZATION_ID,
    scopeType: "PROJECT",
    scopeId: PROJECT_ID,
    providerKey: null,
    name: "cap",
    description: null,
    window: "MONTH",
    limitUsd: new Prisma.Decimal("25.500000"),
    onBreach: "BLOCK",
    timezone: null,
    spentUsd: new Prisma.Decimal("0"),
    currentPeriodStartedAt: now,
    resetsAt: now,
    lastResetAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdById: "usr_1",
    managedByVirtualKeyId: null,
    ...overrides,
  } as GatewayBudgetWithSeats;
}

function cacheRuleRow(overrides: Partial<GatewayCacheRuleResource> = {}): GatewayCacheRuleResource {
  const now = new Date("2026-08-01T00:00:00.000Z");
  return {
    id: "car_1",
    organizationId: ORGANIZATION_ID,
    name: "rule",
    description: null,
    priority: 0,
    enabled: true,
    matchers: {},
    action: { mode: "respect" },
    mode: "RESPECT",
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdById: "usr_1",
    ...overrides,
  };
}

/** Mounts the family behind a stateful idempotency ledger. */
function mountIdempotentGatewayPlatform(app: GatewayApi) {
  const hono = mountFamily({ app, idempotency: statefulIdempotency() });

  return {
    post: (path: string, body: unknown) =>
      hono.request(`/api/gateway/v1${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": IDEMPOTENCY_KEY },
        body: JSON.stringify(body),
      }),
  };
}

describe("the gateway platform family's idempotent creates", () => {
  /** @scenario A retried virtual-key create does not mint a second key */
  it("does not call createVirtualKey twice for a replayed request", async () => {
    const createVirtualKey = vi.fn(async () => ({
      virtualKey: virtualKeyRow(),
      secret: "secret_1",
    }));
    const app = createApiFixture<GatewayApi>({
      ...callerOf,
      organizationIdForProject: async () => ORGANIZATION_ID,
      actorForCredential: () => ({ actor: { kind: "legacyProjectKey" }, actorUserId: "svc" }),
      authorizeVirtualKeyCreate: async () => {},
      createVirtualKey,
      toVirtualKeySnakeDto: async () => virtualKeyDto,
    });
    const world = mountIdempotentGatewayPlatform(app);
    const body = { name: "my key" };

    const first = await world.post("/virtual-keys", body);
    const second = await world.post("/virtual-keys", body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(createVirtualKey).toHaveBeenCalledTimes(1);
  });

  /** @scenario A retried virtual-key rotate does not mint a second secret */
  it("does not call rotateVirtualKey twice for a replayed request", async () => {
    const rotateVirtualKey = vi.fn(async () => ({
      virtualKey: virtualKeyRow(),
      secret: "secret_2",
    }));
    const app = createApiFixture<GatewayApi>({
      ...callerOf,
      organizationIdForProject: async () => ORGANIZATION_ID,
      actorForCredential: () => ({ actor: { kind: "legacyProjectKey" }, actorUserId: "svc" }),
      authorizeVirtualKeyOperation: async () => virtualKeyRow(),
      rotateVirtualKey,
      toVirtualKeySnakeDto: async () => virtualKeyDto,
    });
    const world = mountIdempotentGatewayPlatform(app);

    const first = await world.post("/virtual-keys/vk_1/rotate", {});
    const second = await world.post("/virtual-keys/vk_1/rotate", {});

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(rotateVirtualKey).toHaveBeenCalledTimes(1);
  });

  /** @scenario A retried budget create does not mint a second budget */
  it("does not call createBudget twice for a replayed request", async () => {
    const row = budgetRow();
    const createBudget = vi.fn(async () => row);
    const app = createApiFixture<GatewayApi>({
      getKeyCaller: async () => ({
        organizationId: ORGANIZATION_ID,
        actor: null,
        actorUserId: "user_1",
      }),
      createBudget,
      assertBudgetScopeOpensFor: async () => undefined,
      groupMemberCounts: async () => new Map<string, number>(),
      budgetScopeReach: async () => ({
        reachable: true,
        reachableProjectIds: [PROJECT_ID],
        activeKeyCount: 1,
      }),
    });
    const world = mountIdempotentGatewayPlatform(app);
    const body = {
      scope: { kind: "project", project_id: PROJECT_ID },
      name: "cap",
      window: "month",
      limit_usd: "25.50",
    };

    const first = await world.post("/budgets", body);
    const second = await world.post("/budgets", body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(createBudget).toHaveBeenCalledTimes(1);
  });

  /** @scenario A retried cache-rule create does not mint a second rule */
  /** @scenario The other keyed creates take the same header */
  it("does not call createCacheRule twice for a replayed request", async () => {
    const row = cacheRuleRow();
    const createCacheRule = vi.fn(async () => row);
    const app = createApiFixture<GatewayApi>({
      ...callerOf,
      organizationIdForProject: async () => ORGANIZATION_ID,
      actorForCredential: () => ({ actor: { kind: "legacyProjectKey" }, actorUserId: "svc" }),
      authorizeOrganizationWideOperation: async () => {},
      createCacheRule,
    });
    const world = mountIdempotentGatewayPlatform(app);
    const body = { name: "rule", matchers: { model: "gpt-5-mini" }, action: { mode: "respect" } };

    const first = await world.post("/cache-rules", body);
    const second = await world.post("/cache-rules", body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("X-Idempotent-Replay")).toBe("true");
    expect(createCacheRule).toHaveBeenCalledTimes(1);
  });
});

const budgetBody = {
  scope: { kind: "project", project_id: PROJECT_ID },
  name: "cap",
  window: "month",
  limit_usd: "25.50",
};

/** Mounts the family as the doors hand a caller over: the key caller and the credential context. */
function mountAs({
  app,
  credential,
  keyCaller,
  virtualKeyCaller,
  asked,
  keyHolds,
}: {
  app: GatewayApi;
  credential?: GatewayRequestCredential;
  keyCaller?: GatewayKeyCaller;
  virtualKeyCaller?: GatewayVirtualKeyCaller;
  asked?: KeyDoorQuestion[];
  keyHolds?: (permission: string) => boolean;
}) {
  const hono = mountFamily({
    app,
    idempotency: passthroughIdempotency,
    credential,
    keyCaller,
    virtualKeyCaller,
    asked,
    keyHolds,
  });

  return (path: string, body: unknown) =>
    hono.request(`/api/gateway/v1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
}

describe("the gateway platform family's virtual-key error mapping", () => {
  /** @scenario Rotating a revoked virtual key answers 400, not the generic 500 an unhandled error would */
  it("answers bad_request when the service refuses to rotate a revoked key", async () => {
    const app = createApiFixture<GatewayApi>({
      ...callerOf,
      organizationIdForProject: async () => ORGANIZATION_ID,
      actorForCredential: () => ({ actor: { kind: "legacyProjectKey" }, actorUserId: "svc" }),
      authorizeVirtualKeyOperation: async () => virtualKeyRow(),
      rotateVirtualKey: async () => {
        throw new VirtualKeyRevokedError("Cannot rotate a revoked virtual key");
      },
    });
    const hono = mountFamily({ app, idempotency: passthroughIdempotency });

    const response = await hono.request("/api/gateway/v1/virtual-keys/vk_1/rotate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("bad_request");
    expect(body.message).toBe("Cannot rotate a revoked virtual key");
  });
});

describe("the gateway platform family's caller", () => {
  describe("given a scoped API key with the budget grant at the organization", () => {
    /** @scenario "A scoped API key with the budget grant at the organization creates a budget" */
    it("creates the budget as the key's owning user, 201", async () => {
      const asked: KeyDoorQuestion[] = [];
      const getKeyCaller = vi.fn<GatewayApi["getKeyCaller"]>(async () => ({
        organizationId: ORGANIZATION_ID,
        actor: scopedKey,
        actorUserId: "user_1",
      }));
      const createBudget = vi.fn(async () => budgetRow());
      const post = mountAs({
        credential: scopedKey,
        keyCaller: ORGANIZATION_KEY_CALLER,
        asked,
        app: createApiFixture<GatewayApi>({
          getKeyCaller,
          createBudget,
          assertBudgetScopeOpensFor: async () => undefined,
          groupMemberCounts: async () => new Map<string, number>(),
          budgetScopeReach: async () => ({
            reachable: true,
            reachableProjectIds: [PROJECT_ID],
            activeKeyCount: 1,
          }),
        }),
      });

      const response = await post("/budgets", budgetBody);

      expect(response.status).toBe(201);
      expect(asked).toEqual([{ permission: "gatewayBudgets:create", reach: "organization" }]);
      expect(getKeyCaller).toHaveBeenCalledWith({ caller: ORGANIZATION_KEY_CALLER });
      expect(createBudget).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "user_1" }));
    });
  });

  describe("given a key without the budget grant at the organization", () => {
    /** @scenario "A key without the budget grant at the organization is refused by code" */
    it("answers 403 permission_denied and creates no budget", async () => {
      const createBudget = vi.fn(async () => budgetRow());
      const post = mountAs({
        credential: scopedKey,
        keyHolds: () => false,
        app: createApiFixture<GatewayApi>({ createBudget }),
      });

      const response = await post("/budgets", budgetBody);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ code: "permission_denied" });
      expect(createBudget).not.toHaveBeenCalled();
    });
  });

  describe("given a scoped API key creating a virtual key", () => {
    it("mints the key as the key's owning user, 201", async () => {
      const createVirtualKey = vi.fn(async () => ({
        virtualKey: virtualKeyRow(),
        secret: "secret_1",
      }));
      const post = mountAs({
        virtualKeyCaller: PROJECT_KEY_CALLER,
        app: createApiFixture<GatewayApi>({
          ...callerOf,
          authorizeVirtualKeyCreate: async () => {},
          createVirtualKey,
          toVirtualKeySnakeDto: async () => virtualKeyDto,
        }),
      });

      const response = await post("/virtual-keys", { name: "ci-key" });

      expect(response.status).toBe(201);
      expect(createVirtualKey).toHaveBeenCalledWith(
        expect.objectContaining({ actorUserId: "user_1" }),
      );
    });
  });

  describe("given a legacy project key", () => {
    /** @scenario "A legacy project key's own-project key is attributed to the machine principal" */
    it("mints its own project's key as svc_<projectId>, 201", async () => {
      const createVirtualKey = vi.fn(async () => ({
        virtualKey: virtualKeyRow(),
        secret: "secret_1",
      }));
      const post = mountAs({
        virtualKeyCaller: { kind: "project", projectId: PROJECT_ID },
        app: createApiFixture<GatewayApi>({
          ...callerOf,
          authorizeVirtualKeyCreate: async () => {},
          createVirtualKey,
          toVirtualKeySnakeDto: async () => virtualKeyDto,
        }),
      });

      const response = await post("/virtual-keys", { name: "ci-key" });

      expect(response.status).toBe(201);
      expect(createVirtualKey).toHaveBeenCalledWith(
        expect.objectContaining({ actorUserId: `svc_${PROJECT_ID}` }),
      );
    });
  });
});

describe("the reach each key-door route declares", () => {
  /** Every request is refused at the door, so only the declaration is exercised. */
  async function askedBy(
    requests: readonly (readonly [method: string, path: string, body?: unknown])[],
    keyCaller: GatewayKeyCaller = ORGANIZATION_KEY_CALLER,
  ) {
    const asked: KeyDoorQuestion[] = [];
    const hono = mountFamily({
      app: createApiFixture<GatewayApi>({}),
      idempotency: passthroughIdempotency,
      keyCaller,
      asked,
      keyHolds: () => false,
    });
    const statuses: number[] = [];
    for (const [method, path, body] of requests) {
      const response = await hono.request(`/api/gateway/v1${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      statuses.push(response.status);
    }

    return { asked, statuses };
  }

  describe("given the virtual key routes", () => {
    it("asks the door each route's permission at the reach of the key's grants", async () => {
      const { asked, statuses } = await askedBy([
        ["GET", "/virtual-keys"],
        ["POST", "/virtual-keys", { name: "ci-key" }],
        ["GET", "/virtual-keys/vk_1"],
        ["GET", "/virtual-keys/vk_1/spend"],
        ["PATCH", "/virtual-keys/vk_1", { name: "renamed" }],
        ["POST", "/virtual-keys/vk_1/rotate", {}],
        ["POST", "/virtual-keys/vk_1/disable", {}],
        ["POST", "/virtual-keys/vk_1/enable", {}],
        ["POST", "/virtual-keys/vk_1/revoke", {}],
      ]);

      expect(asked).toEqual(
        [
          "virtualKeys:view",
          "virtualKeys:create",
          "virtualKeys:view",
          "gatewayUsage:view",
          "virtualKeys:update",
          "virtualKeys:rotate",
          "virtualKeys:update",
          "virtualKeys:update",
          "virtualKeys:delete",
        ].map((permission) => ({ permission, reach: "grants" })),
      );
      expect(new Set(statuses)).toEqual(new Set([403]));
    });
  });

  describe("given the budget writes, called by a key that resolved one project", () => {
    /** @scenario A budget write is checked at the organization whatever key calls it */
    it("asks the door each write's permission at the organization", async () => {
      const { asked, statuses } = await askedBy(
        [
          ["POST", "/budgets", budgetBody],
          ["PATCH", "/budgets/bgt_1", { limit_usd: "300" }],
          ["DELETE", "/budgets/bgt_1"],
          ["POST", "/budgets/bgt_1/reset", {}],
        ],
        PROJECT_KEY_CALLER,
      );

      expect(asked).toEqual(
        [
          "gatewayBudgets:create",
          "gatewayBudgets:update",
          "gatewayBudgets:delete",
          "gatewayBudgets:update",
        ].map((permission) => ({ permission, reach: "organization" })),
      );
      expect(new Set(statuses)).toEqual(new Set([403]));
    });
  });

  describe("given the budget reads", () => {
    it("asks the door the view permission with no reach, leaving it at the key's own", async () => {
      const { asked, statuses } = await askedBy([
        ["GET", "/budgets"],
        ["GET", "/budgets/bgt_1"],
      ]);

      expect(asked).toStrictEqual([
        { permission: "gatewayBudgets:view", reach: undefined },
        { permission: "gatewayBudgets:view", reach: undefined },
      ]);
      expect(new Set(statuses)).toEqual(new Set([403]));
    });
  });
});

describe("the gateway budget routes behind the key door", () => {
  const readAt = Temporal.Instant.from("2026-08-02T00:00:00.000Z");

  describe("given an organization key that names no project", () => {
    /** @scenario The budget routes take an organization key and hand its caller to the application */
    it("lists the organization's budgets for the caller the key door resolved", async () => {
      const asked: KeyDoorQuestion[] = [];
      const getKeyCaller = vi.fn<GatewayApi["getKeyCaller"]>(async () => ({
        organizationId: ORGANIZATION_ID,
        actor: null,
        actorUserId: "user_1",
      }));
      const listBudgetPageWithHealth = vi.fn(async () => ({
        budgets: [budgetRow()],
        spendAvailable: true,
        readAt,
        scopeReach: new Map(),
        total: 1,
      }));
      const app = createApiFixture<GatewayApi>({
        getKeyCaller,
        listBudgetPageWithHealth,
        groupMemberCounts: async () => new Map<string, number>(),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency, asked });

      const response = await hono.request("/api/gateway/v1/budgets");

      expect(response.status).toBe(200);
      expect(asked).toStrictEqual([{ permission: "gatewayBudgets:view", reach: undefined }]);
      expect(getKeyCaller).toHaveBeenCalledWith({ caller: ORGANIZATION_KEY_CALLER });
      expect(listBudgetPageWithHealth).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORGANIZATION_ID }),
      );
      const body = (await response.json()) as { data: { id: string }[] };
      expect(body.data.map((budget) => budget.id)).toEqual(["bgt_1"]);
    });

    /** @scenario A budget listing carries each row's scope reach */
    it("carries scope_reach from the application's per-row reach read", async () => {
      const app = createApiFixture<GatewayApi>({
        getKeyCaller: async () => ({
          organizationId: ORGANIZATION_ID,
          actor: null,
          actorUserId: "user_1",
        }),
        listBudgetPageWithHealth: async () => ({
          budgets: [budgetRow()],
          spendAvailable: true,
          readAt,
          scopeReach: new Map([
            ["bgt_1", { budgetId: "bgt_1", reachable: false, reachableProjectIds: [] }],
          ]),
          total: 1,
        }),
        groupMemberCounts: async () => new Map<string, number>(),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency });

      const response = await hono.request("/api/gateway/v1/budgets");

      const body = (await response.json()) as { data: { scope_reach?: string }[] };
      expect(body.data[0]?.scope_reach).toBe("unreachable");
    });

    /** @scenario A budget read on its own carries its scope reach */
    it("carries scope_reach on the by-id read", async () => {
      const app = createApiFixture<GatewayApi>({
        getKeyCaller: async () => ({
          organizationId: ORGANIZATION_ID,
          actor: null,
          actorUserId: "user_1",
        }),
        assertBudgetOpensFor: async () => undefined,
        getBudgetWithHealth: async () => ({
          budget: budgetRow(),
          spendAvailable: true,
          readAt,
          unreachableByAnyKey: true,
        }),
        groupMemberCounts: async () => new Map<string, number>(),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency });

      const response = await hono.request("/api/gateway/v1/budgets/bgt_1");

      expect(response.status).toBe(200);
      const body = (await response.json()) as { budget: { scope_reach?: string } };
      expect(body.budget.scope_reach).toBe("unreachable");
    });

    /** @scenario The budget routes take an organization key and hand its caller to the application */
    it("creates a budget once the door admitted the key at the organization", async () => {
      const asked: KeyDoorQuestion[] = [];
      const getKeyCaller = vi.fn<GatewayApi["getKeyCaller"]>(async () => ({
        organizationId: ORGANIZATION_ID,
        actor: null,
        actorUserId: "user_1",
      }));
      const createBudget = vi.fn(async () => budgetRow({ scopeType: "TEAM", scopeId: "team_1" }));
      const app = createApiFixture<GatewayApi>({
        getKeyCaller,
        createBudget,
        assertBudgetScopeOpensFor: async () => undefined,
        groupMemberCounts: async () => new Map<string, number>(),
        budgetScopeReach: async () => ({
          reachable: true,
          reachableProjectIds: [PROJECT_ID],
          activeKeyCount: 1,
        }),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency, asked });

      const response = await hono.request("/api/gateway/v1/budgets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: { kind: "team", team_id: "team_1" },
          name: "Payments monthly",
          window: "month",
          limit_usd: "150",
        }),
      });

      expect(response.status).toBe(201);
      expect(asked).toEqual([{ permission: "gatewayBudgets:create", reach: "organization" }]);
      expect(getKeyCaller).toHaveBeenCalledWith({ caller: ORGANIZATION_KEY_CALLER });
      expect(createBudget).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORGANIZATION_ID, actorUserId: "user_1" }),
      );
    });

    describe("when the key does not hold the permission", () => {
      /** @scenario The budget routes take an organization key and hand its caller to the application */
      it("answers 403 permission_denied and never reaches the write", async () => {
        const world = mountGatewayPlatform({ allowedAtOrganization: [] });

        const response = await world.archiveBudgetRequest("budget_1");

        expect(response.status).toBe(403);
        const body = (await response.json()) as { code: string };
        expect(body.code).toBe("permission_denied");
        expect(world.archiveBudget).not.toHaveBeenCalled();
      });
    });
  });

  describe("when a budget's limit is raised", () => {
    /** @scenario A budget update answers with the spend the listing reports */
    it("answers with the live spend, not the stored column", async () => {
      const written = budgetRow({ limitUsd: new Prisma.Decimal("300") });
      const live = budgetRow({
        limitUsd: new Prisma.Decimal("300"),
        spentUsd: new Prisma.Decimal("100.14"),
      });
      const app = createApiFixture<GatewayApi>({
        getKeyCaller: async () => ({
          organizationId: ORGANIZATION_ID,
          actor: null,
          actorUserId: "user_1",
        }),
        assertBudgetOpensFor: async () => undefined,
        updateBudget: async () => written,
        getBudgetWithHealth: async () => ({
          budget: live,
          spendAvailable: true,
          readAt,
          unreachableByAnyKey: false,
        }),
        groupMemberCounts: async () => new Map<string, number>(),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency });

      const response = await hono.request("/api/gateway/v1/budgets/bgt_1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit_usd: "300" }),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { budget: { spent_usd: string; limit_usd: string } };
      expect(Number(body.budget.spent_usd)).toBeCloseTo(100.14);
    });
  });

  describe("when a budget is reset", () => {
    /** @scenario A budget reset answers with the row it moved, carrying no reach read */
    it("does not carry scope_reach", async () => {
      const app = createApiFixture<GatewayApi>({
        getKeyCaller: async () => ({
          organizationId: ORGANIZATION_ID,
          actor: null,
          actorUserId: "user_1",
        }),
        assertBudgetOpensFor: async () => undefined,
        resetBudget: async () => budgetRow(),
        getBudgetWithHealth: async () => ({
          budget: budgetRow(),
          spendAvailable: true,
          readAt,
          unreachableByAnyKey: true,
        }),
        groupMemberCounts: async () => new Map<string, number>(),
      });
      const hono = mountFamily({ app, idempotency: passthroughIdempotency });

      const response = await hono.request("/api/gateway/v1/budgets/bgt_1/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      expect(response.status).toBe(200);
      const body = (await response.json()) as { budget: { scope_reach?: string } };
      expect(body.budget.scope_reach).toBeUndefined();
    });
  });
});
