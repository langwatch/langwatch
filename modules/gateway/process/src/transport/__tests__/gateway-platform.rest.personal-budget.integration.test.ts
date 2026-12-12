/**
 * @vitest-environment node
 * Who reads or writes a member's budget over REST, off the real application on its memory twins.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  type IdempotentRunner,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  GatewayBudget,
  GatewayKeyCaller,
  GatewayRequestCredential,
} from "@langwatch/gateway-contract";
import { MemberNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { nowInstant, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { memoryVirtualKeySeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import {
  MemoryGatewayStore,
  memoryGatewayDecimal,
} from "../../repositories/memory/memory.gateway.store.ts";
import {
  gatewayKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
  gatewayVirtualKeyCaller,
} from "../gateway-platform.rest.ts";
import { memoryGatewayApp } from "./support/gateway-memory-app.fixture.ts";

const ORG_ID = "org_1";
const PROJECT_ID = "project_1";
const BUDGET_ID = "bdg_1";
const OTHERS_PERSONAL = "virtualKeys:viewOtherPersonal";

/** Each API key: the user it acts for, if any, and what it holds at the organization. */
const API_KEYS = {
  ak_owner: { userId: "usr_owner", atOrganization: [] },
  ak_admin: { userId: "usr_admin", atOrganization: [OTHERS_PERSONAL] },
  ak_viewer: { userId: "usr_viewer", atOrganization: [] },
  ak_service: { userId: null, atOrganization: [] },
  ak_service_granted: { userId: null, atOrganization: [OTHERS_PERSONAL] },
} as const;
type ApiKeyId = keyof typeof API_KEYS;

/** The project's own credential, which acts for no one. */
const PROJECT_KEY = "project_key";

/** Who sends a request: one of the API keys above, or the project's credential. */
type CallerId = ApiKeyId | typeof PROJECT_KEY;

const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

/** What the seeded budget is scoped to: a scope and its id. */
type BudgetScope = Pick<GatewayBudget, "scopeType" | "scopeId">;

/** The seeded budget's scope unless a scenario names another: one member, `usr_owner`. */
const OWNERS_SCOPE: BudgetScope = { scopeType: "PRINCIPAL", scopeId: "usr_owner" };

function budgetOf({
  scopeType,
  scopeId,
  id = BUDGET_ID,
  createdAt = "2026-01-01T00:00:00Z",
}: BudgetScope & { id?: string; createdAt?: string }): GatewayBudget {
  const now = nowInstant();
  return {
    id,
    organizationId: ORG_ID,
    scopeType,
    scopeId,
    name: "budget",
    description: null,
    window: "MONTH",
    onBreach: "BLOCK",
    limitUsd: memoryGatewayDecimal("100.00"),
    spentUsd: memoryGatewayDecimal("0.00"),
    timezone: null,
    providerKey: null,
    externalId: null,
    metadata: null,
    currentPeriodStartedAt: now.subtract({ hours: 2 }),
    resetsAt: now.add({ hours: 24 * 30 }),
    lastResetAt: null,
    cycleAnchorAt: null,
    archivedAt: null,
    createdAt: Temporal.Instant.from(createdAt),
    updatedAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
    createdById: "usr_admin",
    managedByVirtualKeyId: null,
  };
}

/** A write on `/budgets/:id`: its method, the path after the id, and its body. */
type BudgetWrite = { method: string; suffix: string; body: unknown };

const WRITES: Record<string, BudgetWrite> = {
  edit: { method: "PATCH", suffix: "", body: { name: "renamed" } },
  archive: { method: "DELETE", suffix: "", body: undefined },
  reset: { method: "POST", suffix: "/reset", body: {} },
};

/** Members of the organization; any other user id is not one. */
const MEMBERS: readonly string[] = ["usr_owner", "usr_admin", "usr_viewer"];

/** Every key the scenarios name, who made or holds it, and its organization if not ours. */
const KEYS = {
  vk_personal: { principalUserId: "usr_owner", createdById: "usr_owner" },
  vk_shared: { principalUserId: null, createdById: "usr_admin" },
  vk_foreign: { principalUserId: null, createdById: "usr_admin", organizationId: "org_2" },
} as const;

/** One request to the platform routes, made with the caller's key. */
type PlatformRequest = { method: string; path: string; body?: unknown };

/** The platform routes over the seeded budget on `scope` and the keys above, for one caller. */
async function platformAs({
  caller,
  scope = OWNERS_SCOPE,
  others = [],
  store = MemoryGatewayStore.create(),
}: {
  caller: CallerId;
  scope?: BudgetScope;
  /** More budgets beside the seeded one, each under its own id. */
  others?: readonly GatewayBudget[];
  /** The store the app writes to, for a scenario that reads it back past every door. */
  store?: MemoryGatewayStore;
}) {
  store.budgets.set(BUDGET_ID, budgetOf(scope));
  for (const other of others) store.budgets.set(other.id, other);
  const { repositories } = new MemoryGatewayRepositories(store);
  for (const [id, owner] of Object.entries(KEYS)) {
    await repositories.virtualKeys.create({
      ...memoryVirtualKeySeed({ id, name: id, organizationId: ORG_ID }),
      ...owner,
    });
  }
  const app = await memoryGatewayApp({
    channels: MemoryGatewayChannels.create(),
    repositories,
    authz: createApiFixture<AuthzApi>({
      hasApiKeyPermission: async ({ apiKeyId: keyId, scope, permission }) => {
        const held: readonly string[] = API_KEYS[keyId as ApiKeyId].atOrganization;
        return scope.type === "org" && scope.id === ORG_ID && held.includes(permission);
      },
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORG_ID,
      listIdsByOrganization: async () => [PROJECT_ID],
      listTraceDestinations: async () => [],
    }),
    organizations: createApiFixture<OrganizationApi>({
      listGroupsForMember: async () => [],
      getMember: async ({ organizationId, userId }) => {
        if (!MEMBERS.includes(userId)) throw new MemberNotFoundError(userId);
        return {
          userId,
          organizationId,
          role: "MEMBER",
          disabledAt: null,
          createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
          updatedAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
          user: { id: userId, name: userId, email: `${userId}@example.test` },
          teams: [],
        };
      },
    }),
  });
  const keyCaller: GatewayKeyCaller =
    caller === PROJECT_KEY
      ? { kind: "project", projectId: PROJECT_ID }
      : {
          kind: "apiKey",
          apiKeyId: caller,
          userId: API_KEYS[caller].userId,
          organizationId: ORG_ID,
        };
  const credential: GatewayRequestCredential =
    keyCaller.kind === "project" ? { kind: "legacyProjectKey" } : keyCaller;
  const door = () => ({
    actor: { type: "api_key" as const, id: caller },
    scope: { tier: "organization" as const, id: ORG_ID },
  });
  const hono = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: { authenticate: door, identify: door },
    doors: { api_key: { authenticate: door, identify: door } },
    idempotency: passthroughIdempotency,
  }).mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayRestCredential, () => credential),
      bindMiddlewareContext(gatewayKeyCaller, () => keyCaller),
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => keyCaller),
    ],
  });

  return async ({ method, path, body }: PlatformRequest) => {
    const response = await hono.request(`/api/gateway/v1${path}`, {
      method,
      headers: { Authorization: "Bearer sk-lw-test", "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
}

/** Reads, or writes with `write`, the budget at `/budgets/:id` as one caller. */
async function callAs({ caller, scope }: { caller: CallerId; scope?: BudgetScope }) {
  const send = await platformAs({ caller, scope });
  return ({ id = BUDGET_ID, write }: { id?: string; write?: BudgetWrite } = {}) =>
    send({
      method: write?.method ?? "GET",
      path: `/budgets/${id}${write?.suffix ?? ""}`,
      body: write?.body,
    });
}

/** Creates a budget on `scope` (the wire's snake spelling) as one caller. */
async function createAs({ caller, scope }: { caller: CallerId; scope: object }) {
  const send = await platformAs({ caller });
  return send({
    method: "POST",
    path: "/budgets",
    body: { name: "created", scope, window: "month", limit_usd: "10" },
  });
}

/**
 * Beside the seeded budget, `usr_owner`'s (2026-01-01), newest first: two more of `usr_owner`'s,
 * then a shared key's and the organization's.
 */
const LISTED_BESIDE = [
  budgetOf({
    scopeType: "VIRTUAL_KEY",
    scopeId: "vk_personal",
    id: "bdg_personal_key",
    createdAt: "2026-01-05T00:00:00Z",
  }),
  budgetOf({
    scopeType: "ATTRIBUTED_USER",
    scopeId: "vk_personal",
    id: "bdg_personal_end_users",
    createdAt: "2026-01-04T00:00:00Z",
  }),
  budgetOf({
    scopeType: "VIRTUAL_KEY",
    scopeId: "vk_shared",
    id: "bdg_shared_key",
    createdAt: "2026-01-03T00:00:00Z",
  }),
  budgetOf({
    scopeType: "ORGANIZATION",
    scopeId: ORG_ID,
    id: "bdg_organization",
    createdAt: "2026-01-02T00:00:00Z",
  }),
];
const EVERY_LISTED = [...LISTED_BESIDE.map(({ id }) => id), BUDGET_ID];

/** One page of `GET /budgets`, as its body reads. */
type BudgetPage = { data: { id: string }[]; next_cursor: string | null };

/** Walks `GET /budgets` to its end as one caller, `limit` per page: each page's budget ids. */
async function pagesListedBy({
  caller,
  limit,
  others = LISTED_BESIDE,
}: {
  caller: CallerId;
  limit: number;
  others?: readonly GatewayBudget[];
}) {
  const send = await platformAs({ caller, others });
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const after = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
    const answer = await send({ method: "GET", path: `/budgets?limit=${limit}${after}` });
    const page = answer.body as BudgetPage;
    pages.push(page.data.map(({ id }) => id));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return pages;
}

/** Before each shared budget, newest first, a run of `usr_owner`'s own: some longer than a page. */
const OWN_RUNS_BEFORE_SHARED = [4, 1, 0, 5, 0, 1, 4, 2, 3];
const TRAILING_OWN = 4;

/** Shared budgets interleaved with more of `usr_owner`'s own than a page holds, newest first. */
function interleavedBudgets(): { budgets: GatewayBudget[]; shared: string[] } {
  const budgets: GatewayBudget[] = [];
  const createdAt = () =>
    Temporal.Instant.from("2026-03-01T00:00:00Z").subtract({ minutes: budgets.length }).toString();
  const own = (id: string) =>
    budgetOf({ scopeType: "PRINCIPAL", scopeId: "usr_owner", id, createdAt: createdAt() });
  const shared: string[] = [];
  for (const [index, run] of OWN_RUNS_BEFORE_SHARED.entries()) {
    for (let step = 0; step < run; step++) budgets.push(own(`bdg_own_${index}_${step}`));
    const id = `bdg_shared_${index}`;
    const at = createdAt();
    budgets.push(budgetOf({ scopeType: "ORGANIZATION", scopeId: ORG_ID, id, createdAt: at }));
    shared.push(id);
  }
  for (let step = 0; step < TRAILING_OWN; step++) budgets.push(own(`bdg_own_trailing_${step}`));
  return { budgets, shared };
}

/** Seven of `usr_owner`'s own budgets, newest first, then a shared one older than them all. */
function crowdedByOwnBudgets(): { own: GatewayBudget[]; shared: GatewayBudget } {
  const at = (minutes: number) =>
    Temporal.Instant.from("2026-03-01T00:00:00Z").subtract({ minutes }).toString();
  const own = Array.from({ length: 7 }, (_, index) =>
    budgetOf({
      scopeType: "PRINCIPAL",
      scopeId: "usr_owner",
      id: `bdg_cap_own_${index}`,
      createdAt: at(index),
    }),
  );
  const shared = budgetOf({
    scopeType: "ORGANIZATION",
    scopeId: ORG_ID,
    id: "bdg_cap_shared",
    createdAt: at(own.length),
  });
  return { own, shared };
}

/** Every text `cursor` reads as: itself, and each part of it decoded as base64url, then as hex. */
function readingsOf(cursor: string): string[] {
  const decoded = cursor.split(".").map((part) => Buffer.from(part, "base64url").toString("utf8"));
  const hex = decoded.flatMap((text) =>
    text.split(":").map((part) => Buffer.from(part, "hex").toString("utf8")),
  );
  return [cursor, ...decoded, ...hex];
}

describe("GET /budgets, beside personal budgets of one member", () => {
  /** @scenario "A budget list leaves out the personal budgets its reader could not open" */
  it("lists every budget to a key acting for that member", async () => {
    expect((await pagesListedBy({ caller: "ak_owner", limit: 50 })).flat()).toEqual(EVERY_LISTED);
  });

  /** @scenario "A budget list leaves out the personal budgets its reader could not open" */
  it("lists every budget to a key holding the permission at the organization", async () => {
    const listed = await pagesListedBy({ caller: "ak_admin", limit: 50 });

    expect(listed.flat()).toEqual(EVERY_LISTED);
  });

  /** @scenario "A budget list leaves out the personal budgets its reader could not open" */
  it("lists any other key only the shared budgets, filling each page past the left-out ones", async () => {
    const byTwo = await pagesListedBy({ caller: "ak_viewer", limit: 2 });
    const byOne = await pagesListedBy({ caller: "ak_service", limit: 1 });

    expect(byTwo[0]).toEqual(["bdg_shared_key", "bdg_organization"]);
    expect(byTwo.flat()).toEqual(["bdg_shared_key", "bdg_organization"]);
    expect(byOne.flat()).toEqual(["bdg_shared_key", "bdg_organization"]);
  });

  /** @scenario "A budget list leaves out the personal budgets its reader could not open" */
  it("fills every page to its limit past runs of left-out budgets longer than a page, and ends", async () => {
    const { budgets, shared } = interleavedBudgets();
    const limit = 3;

    const pages = await pagesListedBy({ caller: "ak_viewer", limit, others: budgets });

    expect(pages.flat()).toEqual(shared);
    // Nine shared budgets fill three pages; the third is full, so one empty page ends the walk.
    expect(pages.map((page) => page.length)).toEqual([3, 3, 3, 0]);
  });

  /** @scenario "A budget list leaves out the personal budgets its reader could not open" */
  it("answers a short page with a cursor once five page reads found only left-out budgets", async () => {
    const { own, shared } = crowdedByOwnBudgets();

    const pages = await pagesListedBy({ caller: "ak_viewer", limit: 1, others: [...own, shared] });

    // Five reads of one left-out budget each end the first page empty, its cursor after them.
    expect(pages).toEqual([[], ["bdg_cap_shared"], []]);
  });
});

describe("GET /budgets, a cursor handed out past budgets its reader may not see", () => {
  /** `ak_viewer`'s first page of one, read past the owner's own budgets, and a send to read on. */
  async function firstPageAfterLeftOut() {
    const { own, shared } = crowdedByOwnBudgets();
    const send = await platformAs({ caller: "ak_viewer", others: [...own, shared] });
    const page = (await send({ method: "GET", path: "/budgets?limit=1" })).body as BudgetPage;
    if (page.next_cursor === null) throw new Error("the first page handed out no cursor");
    return { send, own, rows: page.data, cursor: page.next_cursor };
  }

  /** The page after `cursor`, of one budget, as `send` reads it. */
  function pageAfter({
    send,
    cursor,
  }: {
    send: Awaited<ReturnType<typeof platformAs>>;
    cursor: string;
  }) {
    return send({ method: "GET", path: `/budgets?limit=1&cursor=${encodeURIComponent(cursor)}` });
  }

  /** @scenario "A budget list's cursor names no budget its reader was not served" */
  it("names no left-out budget's id or creation time, however it is decoded", async () => {
    const { own, rows, cursor } = await firstPageAfterLeftOut();

    expect(rows).toEqual([]);
    for (const reading of readingsOf(cursor)) {
      for (const budget of own) {
        expect(reading).not.toContain(budget.id);
        expect(reading).not.toContain(String(budget.createdAt.epochMilliseconds));
        expect(reading).not.toContain(budget.createdAt.toString());
      }
    }
  });

  /** @scenario "A budget list's cursor names no budget its reader was not served" */
  it("still pages on to the shared budget past the left-out ones", async () => {
    const { send, cursor } = await firstPageAfterLeftOut();

    const next = (await pageAfter({ send, cursor })).body as BudgetPage;

    expect(next.data.map(({ id }) => id)).toEqual(["bdg_cap_shared"]);
  });

  /** @scenario "A budget list's cursor names no budget its reader was not served" */
  it("refuses a cursor altered after it was handed out as an invalid cursor", async () => {
    const { send, cursor } = await firstPageAfterLeftOut();
    const flipped = cursor.at(-2) === "A" ? "B" : "A";
    const altered = `${cursor.slice(0, -2)}${flipped}${cursor.slice(-1)}`;

    const answer = await pageAfter({ send, cursor: altered });

    expect(answer).toMatchObject({ status: 400, body: { code: "invalid_cursor" } });
  });

  /** @scenario "A budget list's cursor names no budget its reader was not served" */
  it("refuses a cursor sealed under another key, or one naming a budget in the clear", async () => {
    const { send } = await firstPageAfterLeftOut();
    const { cursor: foreign } = await firstPageAfterLeftOut();
    const keyset = `${Date.now()}\x00bdg_cap_shared`;
    const inTheClear = Buffer.from(keyset, "utf8").toString("base64url");

    for (const cursor of [foreign, inTheClear]) {
      const answer = await pageAfter({ send, cursor });

      expect(answer).toMatchObject({ status: 400, body: { code: "invalid_cursor" } });
    }
  });
});

describe("GET /budgets/:id, a budget scoped to one member", () => {
  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a key acting for its owner", async () => {
    const read = await callAs({ caller: "ak_owner" });

    expect((await read()).status).toBe(200);
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a key acting for an admin that holds the permission at the organization", async () => {
    const read = await callAs({ caller: "ak_admin" });

    expect((await read()).status).toBe(200);
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a key acting for a viewer exactly as for a budget that does not exist", async () => {
    const read = await callAs({ caller: "ak_viewer" });

    const refused = await read();

    expect(refused.status).toBe(404);
    expect(refused).toEqual(await read({ id: "bdg_unknown" }));
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers an organization key with no user as not found, unless it holds the permission", async () => {
    const plain = await callAs({ caller: "ak_service" });
    const granted = await callAs({ caller: "ak_service_granted" });

    const refused = await plain();

    expect(refused.status).toBe(404);
    expect(refused).toEqual(await plain({ id: "bdg_unknown" }));
    expect((await granted()).status).toBe(200);
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a project key exactly as for a budget that does not exist", async () => {
    const read = await callAs({ caller: PROJECT_KEY });

    const refused = await read();

    expect(refused.status).toBe(404);
    expect(refused).toEqual(await read({ id: "bdg_unknown" }));
  });
});

describe("GET /budgets/:id, a budget capping each end user of a key", () => {
  const onPersonalKey: BudgetScope = { scopeType: "ATTRIBUTED_USER", scopeId: "vk_personal" };

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a key acting for the personal key's owner, or for an admin holding the permission", async () => {
    const owner = await callAs({ caller: "ak_owner", scope: onPersonalKey });
    const admin = await callAs({ caller: "ak_admin", scope: onPersonalKey });

    expect((await owner()).status).toBe(200);
    expect((await admin()).status).toBe(200);
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a viewer's key on a personal key's end users exactly as for a budget that does not exist", async () => {
    const read = await callAs({ caller: "ak_viewer", scope: onPersonalKey });

    const refused = await read();

    expect(refused.status).toBe(404);
    expect(refused).toEqual(await read({ id: "bdg_unknown" }));
    expect(JSON.stringify(refused.body)).not.toMatch(/spent|end_users/);
  });

  /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
  it("answers a viewer's key on a shared key's end users", async () => {
    const read = await callAs({
      caller: "ak_viewer",
      scope: { scopeType: "ATTRIBUTED_USER", scopeId: "vk_shared" },
    });

    expect((await read()).status).toBe(200);
  });
});

describe("PATCH, DELETE and reset on /budgets/:id, a budget scoped to one member", () => {
  for (const [label, write] of Object.entries(WRITES)) {
    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it(`answers a viewer's key's ${label} exactly as for a budget that does not exist`, async () => {
      const call = await callAs({ caller: "ak_viewer" });

      const refused = await call({ write });

      expect(refused.status).toBe(404);
      expect(refused).toEqual(await call({ id: "bdg_unknown", write }));
    });
  }
});

describe("POST /budgets, on one member or on a personal key", () => {
  const member = (id: string) => ({ kind: "principal", principal_user_id: id });
  const key = (id: string) => ({ kind: "virtual_key", virtual_key_id: id });
  const endUsersOf = (id: string) => ({ kind: "attributed_user", anchor_virtual_key_id: id });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("creates a member's budget for a key acting for that member", async () => {
    const created = await createAs({ caller: "ak_owner", scope: member("usr_owner") });

    expect(created.status).toBe(201);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("refuses an organization key with no user a member's budget, unless it holds the permission", async () => {
    const refused = await createAs({ caller: "ak_service", scope: member("usr_owner") });
    const granted = await createAs({ caller: "ak_service_granted", scope: member("usr_owner") });
    const absent = await createAs({ caller: "ak_service_granted", scope: member("usr_unknown") });

    expect(refused).toMatchObject({ status: 400, body: { code: "gateway_scope_org_mismatch" } });
    expect(refused).toEqual(absent);
    expect(granted.status).toBe(201);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("refuses a project key a member's budget, as for a member who does not exist", async () => {
    const refused = await createAs({ caller: PROJECT_KEY, scope: member("usr_owner") });
    const absent = await createAs({ caller: "ak_service_granted", scope: member("usr_unknown") });

    expect(refused).toMatchObject({ status: 400, body: { code: "gateway_scope_org_mismatch" } });
    expect(refused).toEqual(absent);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("refuses a viewer's key a budget on another member's personal key, as for an unknown key", async () => {
    const refused = await createAs({ caller: "ak_viewer", scope: key("vk_personal") });
    const absent = await createAs({ caller: "ak_admin", scope: key("vk_unknown") });
    const own = await createAs({ caller: "ak_owner", scope: key("vk_personal") });

    expect(refused).toMatchObject({ status: 404, body: { code: "virtual_key_not_found" } });
    expect(refused).toEqual(absent);
    expect(own.status).toBe(201);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("refuses a viewer's key a budget capping each end user of another member's personal key, as for an unknown key", async () => {
    const refused = await createAs({ caller: "ak_viewer", scope: endUsersOf("vk_personal") });
    const absent = await createAs({ caller: "ak_admin", scope: endUsersOf("vk_unknown") });
    const own = await createAs({ caller: "ak_owner", scope: endUsersOf("vk_personal") });
    const granted = await createAs({
      caller: "ak_service_granted",
      scope: endUsersOf("vk_personal"),
    });

    expect(refused).toMatchObject({ status: 400, body: { code: "gateway_scope_org_mismatch" } });
    expect(refused).toEqual(absent);
    expect(own.status).toBe(201);
    expect(granted.status).toBe(201);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("creates a budget capping each end user of a shared key for a viewer's key", async () => {
    const created = await createAs({ caller: "ak_viewer", scope: endUsersOf("vk_shared") });

    expect(created.status).toBe(201);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("refuses a key in another organization as an unknown key, and writes no budget", async () => {
    // Read from the store past every door: a list would hide a stray personal budget.
    const store = MemoryGatewayStore.create();
    const send = await platformAs({ caller: "ak_viewer", store });
    const before = [...store.budgets.keys()];
    const create = (virtualKeyId: string) =>
      send({
        method: "POST",
        path: "/budgets",
        body: { name: "created", scope: key(virtualKeyId), window: "month", limit_usd: "10" },
      });

    const refused = await create("vk_foreign");
    const unknown = await create("vk_unknown");

    expect(refused).toMatchObject({ status: 404, body: { code: "virtual_key_not_found" } });
    expect(refused).toEqual(unknown);
    expect([...store.budgets.keys()]).toEqual(before);
  });

  /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
  it("creates a budget on a shared key for an organization key with no user", async () => {
    const created = await createAs({ caller: "ak_service", scope: key("vk_shared") });

    expect(created.status).toBe(201);
  });
});
