/**
 * LangWatchQL inside a personal project, with overseer access on and off: the real tRPC
 * door and analytics app over the real authz app, its rows in memory; the store is a stand-in.
 * @see specs/lwql/query-params.feature
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 * @vitest-environment node
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { TrpcHost } from "@langwatch/api/trpc";
import type { AuthzApi } from "@langwatch/authz-contract";
import { authzOverMemory, type AuthzOverMemory } from "@langwatch/authz-process/testing";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { resolveRequestBound } from "@langwatch/plans";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { MemoryLangWatchQLPlacementRepository } from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { project } from "../../services/__tests__/project.fixture.ts";
import { analyticsLwqlTrpcTransport } from "../../transport/analytics-lwql.trpc.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets, TEST_SESSION_SECRET } from "./analytics-secrets.fixture.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const ACME = "org-acme";
const ORIGIN = "http://clickhouse.test:8123";
const SQL = "SELECT TraceId FROM analytics.traces LIMIT 10";

const OLIVE = "user-olive";
const ADAM = "user-adam";
/** An admin who holds the right to look inside personal projects as well. */
const ADA = "user-ada";
/** Holds analytics:view across the organization, by a custom role. */
const MIA = "user-mia";
/** Holds the right, and nothing else. */
const VERA = "user-vera";
/** Uses the project whose owner is not on record, by a grant on its team. */
const HUGO = "user-hugo";

const OLIVES = project("olives", { isPersonal: true, ownerUserId: OLIVE });
const UNOWNED = project("unowned", { isPersonal: true, ownerUserId: null });
const SHOP = project("shop");
const PROJECTS = [OLIVES, SHOP, UNOWNED];

/** Overseer access to the organization's personal projects. */
const STATES = ["off", "on"] as const;
type State = (typeof STATES)[number];

const KEYS = {
  "Olive's own": { id: "key-olive", userId: OLIVE, createdByUserId: OLIVE },
  "Adam's own": { id: "key-adam", userId: ADAM, createdByUserId: ADAM },
  "one with no user": { id: "key-service", userId: null, createdByUserId: ADAM },
  "one Adam made for Olive": { id: "key-olive-by-adam", userId: OLIVE, createdByUserId: ADAM },
  "one Adam made for Ada": { id: "key-ada-by-adam", userId: ADA, createdByUserId: ADAM },
  "Ada's own": { id: "key-ada", userId: ADA, createdByUserId: ADA },
  "Ada's own, its maker not on record": {
    id: "key-ada-no-maker",
    userId: ADA,
    createdByUserId: null,
  },
  "Mia's own": { id: "key-mia", userId: MIA, createdByUserId: MIA },
  "Vera's own, without the view": {
    id: "key-vera",
    userId: VERA,
    createdByUserId: VERA,
    roleKey: "custom:sender",
  },
  "a staff access key": {
    id: "key-staff",
    userId: null,
    createdByUserId: null,
    isSystemManaged: true,
  },
} as const;
type KeyName = keyof typeof KEYS;

function seedAcme(state: State): AuthzOverMemory {
  const world = authzOverMemory();
  const inAcme = { organizationId: ACME };
  const everywhere = { type: "ORGANIZATION", id: ACME } as const;
  const teamOf = ({ teamId }: { teamId: string }) => ({ type: "TEAM", id: teamId }) as const;

  world.placeProject({ ...inAcme, projectId: SHOP.id, teamId: SHOP.teamId });
  for (const { id, teamId, ownerUserId } of [OLIVES, UNOWNED]) {
    world.placePersonalProject({ ...inAcme, projectId: id, teamId, ownerUserId });
  }
  for (const [userId, role] of [
    [OLIVE, "MEMBER"],
    [ADAM, "ADMIN"],
    [ADA, "ADMIN"],
    [MIA, "MEMBER"],
    [VERA, "MEMBER"],
    [HUGO, "MEMBER"],
  ] as const) {
    world.seatMember({ ...inAcme, userId, role });
  }
  for (const [roleId, permissions] of [
    ["overseer", ["personalProjects:view"]],
    ["analyst", ["analytics:view", "traces:view"]],
    ["sender", ["traces:create"]],
  ] as const) {
    world.defineRole({ ...inAcme, roleId, permissions });
  }
  for (const [userId, roleKey, scope] of [
    [OLIVE, "admin", teamOf(OLIVES)],
    [ADAM, "admin", everywhere],
    [ADA, "admin", everywhere],
    [ADA, "custom:overseer", everywhere],
    [MIA, "custom:analyst", everywhere],
    [VERA, "custom:overseer", everywhere],
    [HUGO, "viewer", teamOf(UNOWNED)],
  ] as const) {
    world.bindRole({ ...inAcme, userId, roleKey, scope });
  }
  for (const key of Object.values(KEYS)) world.placeApiKey({ ...inAcme, roleKey: "admin", ...key });
  world.setOverseerAccess({ ...inAcme, isOn: state === "on" });
  return world;
}

/** The real analytics app, asking `authz` and nobody else who may read what. */
async function analyticsOver({ authz }: { authz: AuthzApi }) {
  const memory = MemoryAnalyticsRepositories.create();
  await memory.lwqlAccessModelAnswer.recordAnswer({ origin: ORIGIN, answer: "provisioned" });
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: (flag) => Promise.resolve(flag === "release_lwql_workbench"),
      }),
      authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: () => Promise.resolve(PLATFORM_DEFAULT_DATA_PRIVACY),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: () => Promise.resolve(ACME),
        findOrganizationId: () => Promise.resolve(ACME),
        findById: (id) => Promise.resolve(PROJECTS.find((each) => each.id === id) ?? null),
        listByOrganization: ({ limit, projectIds }) => {
          const data = PROJECTS.filter(({ id }) => !projectIds || projectIds.includes(id));
          return Promise.resolve({ data, pagination: { page: 1, limit, total: data.length } });
        },
        findLiveNonGovernanceIdsByOrganization: () => Promise.resolve(PROJECTS.map(({ id }) => id)),
        listNamesByIds: ({ projectIds }) =>
          Promise.resolve(
            PROJECTS.filter(({ id }) => projectIds.includes(id)).map(
              ({ id, name, slug, teamId, isPersonal, ownerUserId, kind }) => ({
                id,
                name,
                slug,
                teamId,
                isPersonal,
                ownerUserId,
                kind,
                organizationId: ACME,
              }),
            ),
          ),
      }),
      plans: createApiFixture<EntitlementApi>({
        requestBound: ({ key }) => Promise.resolve(resolveRequestBound(key, "ENTERPRISE")),
      }),
      traces: createApiFixture<TraceApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: {
      ...memory,
      lwqlPlacement: MemoryLangWatchQLPlacementRepository.create({ sharedOrigin: ORIGIN }),
      langWatchQl: {
        ...memory.langWatchQl,
        admin: {
          configured: true,
          target: { url: `${ORIGIN}/`, database: "analytics" },
          statements: {
            command: () => Promise.resolve(),
            rows: () => Promise.resolve([]),
            insert: () => Promise.resolve(),
          },
        },
      },
    },
    config: {
      langwatchQl: {
        url: void 0,
        username: void 0,
        database: void 0,
        tenantSetting: void 0,
        postgresHost: void 0,
        accessModelMode: void 0,
        sqlSingleNode: void 0,
        clickhouseCluster: void 0,
        installMethod: void 0,
        aggregateMaxMembers: void 0,
      },
      tenantAnalyticsConcurrency: 4,
      publicBaseUrl: "https://app.langwatch.test",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: analyticsTestSecrets({
      NEXTAUTH_SECRET: TEST_SESSION_SECRET,
      LWQL_CLICKHOUSE_PASSWORD: "lwql-test-password",
    }),
  });
}

/** The door's decisions and its proof, each authz's own. */
function doorOver({ authz }: { authz: AuthzApi }): Authorize {
  return {
    ...testAuthorizeDefaults,
    getDecision: (input) => authz.getDecision(input),
    getProjectAnyDecision: (input) => authz.getProjectAnyDecision(input),
    checkScopeLineage: (input) => authz.checkScopeLineage(input),
    authorization: async ({ actor, permission, projectId, purpose }) => {
      const scope = await authz.getScope({ projectId });
      if (actor.type !== "user" || scope.type !== "project") throw new Error("not asked here");
      const { authorization } = await authz.authorize({
        principal: { type: "user", id: actor.id },
        permission,
        scope,
        proof: { actor, purpose },
      });
      if (!authorization) throw new Error("no proof was minted");
      return authorization;
    },
  };
}

type Wire = {
  result?: { data: { rows: { TraceId: string }[] } };
  error?: { message: string; data: { error: { meta?: { denialReason?: string } } | null } };
};
/** What a run came to: the projects whose rows it returned, or why it returned none. */
type Outcome = Readonly<{
  status: number;
  read: string[] | null;
  refusal?: string | undefined;
  reason?: string | undefined;
  sentToStore: number;
}>;

const projectsIn = (rows: readonly Record<string, unknown>[]) =>
  rows.map(({ TraceId }) => String(TraceId).replace("trace-in-", "")).toSorted();

async function acme(state: State) {
  const world = seedAcme(state);
  const { authz } = world;
  const app = await analyticsOver({ authz });

  /** `analytics.lwql.query` as a signed-in person calls it on the project they opened. */
  async function run({
    userId,
    from,
    projects,
  }: {
    userId: string;
    from: string;
    projects?: readonly string[] | "all";
  }): Promise<Outcome> {
    const host = TrpcHost.create({
      sessions: SessionReader.create({ verify: async () => ({ userId }) }),
      authz: doorOver({ authz }),
    });
    host.mount(analyticsLwqlTrpcTransport, () => app);
    const request = new Request(`http://api.test${TrpcHost.path}/analytics.lwql.query`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: from, sql: SQL, ...(projects ? { projects } : {}) }),
    });
    const sentBefore = queryMock.mock.calls.length;
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: request,
      router: host.router,
      createContext: () => host.context({ request }),
    });
    const { result, error } = (await response.json()) as Wire;
    return {
      status: response.status,
      read: result ? projectsIn(result.data.rows) : null,
      refusal: error?.message,
      reason: error?.data.error?.meta?.denialReason,
      sentToStore: queryMock.mock.calls.length - sentBefore,
    };
  }

  /** A run by an API key; answers the projects read, or the refusal's code. */
  async function runByKey(name: KeyName, projects: string[] | "all"): Promise<string[] | string> {
    const { id: apiKeyId, userId } = KEYS[name];
    return app
      .runLangWatchQLForKey({
        reach: { kind: "apiKey", apiKeyId, userId, organizationId: ACME },
        door: "rest_api",
        sql: SQL,
        projects,
      })
      .then(
        ({ rows }) => projectsIn(rows),
        (error: Error & { code?: string }) => error.code ?? error.message,
      );
  }

  /** The projects a card's editor offers a person, in id order. */
  const offeredTo = async (userId: string): Promise<string[]> =>
    (await app.listReadableProjects({ projectId: SHOP.id, userId })).map(({ id }) => id).toSorted();

  return { ...world, run, runByKey, offeredTo };
}

/** One row per project, handed out only to a statement run as that project. */
function storeAnswer({ query: statement }: { query: string }) {
  const named = /lwql:project=([^']*)'/.exec(statement)?.[1]?.split(",") ?? [];
  const rows = PROJECTS.filter(({ id }) => named.includes(id)).map(({ id }) => ({
    TraceId: `trace-in-${id}`,
  }));
  return Promise.resolve({
    json: async () => ({
      data: rows,
      meta: [{ name: "TraceId", type: "String" }],
      statistics: { elapsed: 0, rows_read: rows.length, bytes_read: 1 },
    }),
  });
}

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockImplementation(storeAnswer);
});

describe("given a personal project, opened as the request's own", () => {
  const READERS: { who: string; userId: string; opened: string; readsIn: readonly State[] }[] = [
    { who: "its owner", userId: OLIVE, opened: OLIVES.id, readsIn: STATES },
    {
      who: "an organization admin",
      userId: ADAM,
      opened: OLIVES.id,
      readsIn: ["on"],
    },
    {
      who: "someone with an organization-wide custom role",
      userId: MIA,
      opened: OLIVES.id,
      readsIn: ["on"],
    },
    {
      who: "someone with the right to look",
      userId: VERA,
      opened: OLIVES.id,
      readsIn: ["on"],
    },
    {
      who: "whoever uses it by a grant, where no owner is on record",
      userId: HUGO,
      opened: UNOWNED.id,
      readsIn: STATES,
    },
    {
      who: "an organization admin, where no owner is on record",
      userId: ADAM,
      opened: UNOWNED.id,
      readsIn: ["on"],
    },
  ];

  /** @scenario "QP09d With overseer access on, a member's personal project is read as grants allow" */
  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  /** @scenario "QP09h With overseer access on, the right to look reads personal projects" */
  it.each(READERS)("answers $who in the states that let them in", async (reader) => {
    const { userId, opened, readsIn } = reader;
    for (const state of STATES) {
      const outcome = await (await acme(state)).run({ userId, from: opened });

      expect({ state, ...outcome }).toMatchObject(
        readsIn.includes(state)
          ? { state, status: 200, read: [opened], sentToStore: 1 }
          : { state, status: 403, read: null, refusal: "permission_denied", sentToStore: 0 },
      );
    }
  });

  describe("when overseer access is off", () => {
    it.each([
      ["an organization admin", ADAM],
      ["someone with an organization-wide custom role", MIA],
    ])("tells %s that the project is private", async (_who, userId) => {
      const { run } = await acme("off");

      expect(await run({ userId, from: OLIVES.id })).toMatchObject({
        reason: "personal-project-private",
      });
    });
  });
});

describe("given a run that names projects from a shared one", () => {
  /** @scenario "QP09d With overseer access on, a member's personal project is read as grants allow" */
  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  it("reads a personal one for whom a grant lets in only while overseer access is on", async () => {
    for (const state of STATES) {
      const { run } = await acme(state);
      const naming = (userId: string, projects: string[]) =>
        run({ userId, from: SHOP.id, projects });
      const missing = await naming(ADAM, ["no-such-project"]);

      expect(missing).toMatchObject({ status: 404, refusal: "project_not_found", sentToStore: 0 });
      for (const userId of [ADAM, MIA]) {
        for (const projects of [[OLIVES.id], [OLIVES.id, SHOP.id]]) {
          const answered = expect.objectContaining({ status: 200, read: projects });
          expect(await naming(userId, projects)).toEqual(state === "on" ? answered : missing);
        }
      }
    }
  });
});

describe('given a run over "all"', () => {
  /** @scenario "QP09d With overseer access on, a member's personal project is read as grants allow" */
  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  it("holds the personal projects a grant reaches only while overseer access is on", async () => {
    for (const state of STATES) {
      const { run } = await acme(state);
      const over = async (userId: string) =>
        (await run({ userId, from: SHOP.id, projects: "all" })).read;

      expect({ state, adam: await over(ADAM), mia: await over(MIA) }).toEqual({
        state,
        adam: state === "on" ? [OLIVES.id, SHOP.id, UNOWNED.id] : [SHOP.id],
        mia: state === "on" ? [OLIVES.id, SHOP.id, UNOWNED.id] : [SHOP.id],
      });
    }
  });

  /** @scenario "QP09d With overseer access on, a member's personal project is read as grants allow" */
  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  it("offers the same projects in a card's editor", async () => {
    for (const state of STATES) {
      const { offeredTo } = await acme(state);
      const everything = [OLIVES.id, SHOP.id, UNOWNED.id];

      expect(await offeredTo(ADAM)).toEqual(state === "on" ? everything : [SHOP.id]);
      expect(await offeredTo(MIA)).toEqual(state === "on" ? everything : [SHOP.id]);
      expect(await offeredTo(HUGO)).toEqual([UNOWNED.id]);
      expect(await offeredTo(OLIVE)).toEqual([OLIVES.id]);
    }
  });

  /** @scenario "QP09h With overseer access on, the right to look reads personal projects" */
  it("holds the personal projects for the right to look, and no shared one", async () => {
    const { run } = await acme("on");

    expect(await run({ userId: VERA, from: OLIVES.id, projects: "all" })).toMatchObject({
      status: 200,
      read: [OLIVES.id, UNOWNED.id],
    });
    expect(await run({ userId: VERA, from: SHOP.id, projects: "all" })).toMatchObject({
      status: 403,
      sentToStore: 0,
    });
  });
});

describe("given an API key whose run names a personal project", () => {
  const LET_IN: [KeyName, readonly State[]][] = [
    ["Olive's own", ["off", "on"]],
    ["Adam's own", ["on"]],
    ["one with no user", ["on"]],
    ["one Adam made for Olive", ["on"]],
    ["one Adam made for Ada", ["on"]],
    ["Ada's own", ["on"]],
    ["Ada's own, its maker not on record", ["on"]],
    ["Mia's own", ["on"]],
    ["Vera's own, without the view", []],
    ["a staff access key", ["on"]],
  ];

  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  /** @scenario "QP09h With overseer access on, the right to look reads personal projects" */
  it.each(LET_IN)("lets %s in by state: %j", async (name, readsIn) => {
    for (const state of STATES) {
      const { runByKey } = await acme(state);
      const sentBefore = queryMock.mock.calls.length;
      const isLetIn = readsIn.includes(state);

      expect({ state, answer: await runByKey(name, [OLIVES.id]) }).toEqual({
        state,
        answer: isLetIn ? [OLIVES.id] : "project_not_found",
      });
      expect(queryMock.mock.calls.length > sentBefore).toBe(isLetIn);
    }
  });

  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  it('is in its "all" only while overseer access is on', async () => {
    for (const state of STATES) {
      const { runByKey } = await acme(state);
      const everything = [OLIVES.id, SHOP.id, UNOWNED.id];

      for (const name of ["Adam's own", "one with no user", "Mia's own"] as const) {
        expect(await runByKey(name, "all")).toEqual(state === "on" ? everything : [SHOP.id]);
      }
    }
  });
});

type World = Awaited<ReturnType<typeof acme>>;

describe("given the record of looks", () => {
  const rowOf = (because: string, row: object = {}) => ({
    projectId: OLIVES.id,
    metadata: {
      because,
      permission: "analytics:view",
      projectIds: [OLIVES.id],
      ownerUserIds: [OLIVE],
      ...row,
    },
  });
  const unowned = { projectIds: [UNOWNED.id], ownerUserIds: [] };
  const LOOKS: { how: string; state: State; look: (world: World) => unknown; row: object }[] = [
    {
      how: "an admin opens the project",
      state: "on",
      look: ({ run }) => run({ userId: ADAM, from: OLIVES.id }),
      row: { userId: ADAM, ...rowOf("admin") },
    },
    {
      how: "an admin names it from a shared one",
      state: "on",
      look: ({ run }) => run({ userId: ADAM, from: SHOP.id, projects: [OLIVES.id, SHOP.id] }),
      row: { userId: ADAM, ...rowOf("admin") },
    },
    {
      how: 'an admin runs over "all"',
      state: "on",
      look: ({ run }) => run({ userId: ADAM, from: SHOP.id, projects: "all" }),
      row: {
        userId: ADAM,
        ...rowOf("admin", { projectIds: [OLIVES.id, UNOWNED.id] }),
        projectId: undefined,
      },
    },
    {
      how: "someone with the right opens it",
      state: "on",
      look: ({ run }) => run({ userId: VERA, from: OLIVES.id }),
      row: { userId: VERA, ...rowOf("right") },
    },
    {
      how: "someone opens one with no owner on record by a grant, while it is off",
      state: "off",
      look: ({ run }) => run({ userId: HUGO, from: UNOWNED.id }),
      row: { userId: HUGO, ...rowOf("direct-grant", unowned), projectId: UNOWNED.id },
    },
    {
      how: "a key names it by its user's right",
      state: "on",
      look: ({ runByKey }) => runByKey("Ada's own", [OLIVES.id]),
      row: {
        userId: ADA,
        ...rowOf("right", { channel: "api", apiKeyId: "key-ada", apiKeyName: "key-ada" }),
      },
    },
    {
      how: "a key with no user names it",
      state: "on",
      look: ({ runByKey }) => runByKey("one with no user", [OLIVES.id]),
      row: {
        userId: "apikey:key-service",
        ...rowOf("admin", {
          channel: "api",
          apiKeyId: "key-service",
          apiKeyName: "key-service",
        }),
      },
    },
  ];

  /** @scenario "PP18 One look writes one row" */
  it.each(LOOKS)("holds one row for the run when $how", async ({ state, look, row }) => {
    const world = await acme(state);

    await look(world);

    expect(queryMock).toHaveBeenCalled();
    expect(world.personalProjectLooks()).toEqual([row]);
  });

  /** @scenario "PP18b What is not a look writes no row" */
  it("holds none for the owner, for a refusal, or for a grant while it is on", async () => {
    const { run, personalProjectLooks } = await acme("on");

    expect(await run({ userId: OLIVE, from: OLIVES.id })).toMatchObject({ status: 200 });
    expect(await run({ userId: HUGO, from: UNOWNED.id })).toMatchObject({ status: 200 });
    expect(await run({ userId: MIA, from: OLIVES.id })).toMatchObject({ status: 200 });
    expect(await run({ userId: HUGO, from: OLIVES.id })).toMatchObject({ status: 403 });
    expect(await run({ userId: MIA, from: SHOP.id, projects: "all" })).toMatchObject({
      status: 200,
    });
    expect(personalProjectLooks()).toEqual([]);
  });

  describe("when no row can be written", () => {
    const NOT_RECORDED = "personal_project_look_not_recorded";

    /** @scenario "PP19 A look that cannot be recorded is refused" */
    it("refuses a run by the right, or by a direct grant while overseer access is off", async () => {
      const open = await acme("on");
      open.breakAuditTrail();
      const closed = await acme("off");
      closed.breakAuditTrail();
      const refused = { status: 503, read: null, refusal: NOT_RECORDED, sentToStore: 0 };

      expect(await open.run({ userId: VERA, from: OLIVES.id })).toMatchObject(refused);
      for (const projects of [[OLIVES.id], "all"] as const) {
        const byAda = await open.run({ userId: ADA, from: SHOP.id, projects });
        expect(byAda).toMatchObject(refused);
      }
      expect(await open.runByKey("Ada's own", [OLIVES.id])).toBe(NOT_RECORDED);
      expect(await closed.run({ userId: HUGO, from: UNOWNED.id })).toMatchObject(refused);
      expect(queryMock).not.toHaveBeenCalled();
      expect(await open.run({ userId: OLIVE, from: OLIVES.id })).toMatchObject({ status: 200 });
    });

    /** @scenario "PP19b With overseer access on, an admin's look goes ahead without its row" */
    it("runs an admin's query all the same while overseer access is on", async () => {
      const { run, runByKey, breakAuditTrail, personalProjectLooks } = await acme("on");
      breakAuditTrail();
      const asAdam = { userId: ADAM, from: SHOP.id };

      expect(await run({ userId: ADAM, from: OLIVES.id })).toMatchObject({ read: [OLIVES.id] });
      expect(await run({ ...asAdam, projects: [OLIVES.id] })).toMatchObject({ read: [OLIVES.id] });
      expect(await run({ ...asAdam, projects: "all" })).toMatchObject({
        read: [OLIVES.id, SHOP.id, UNOWNED.id],
      });
      expect(await runByKey("Adam's own", [OLIVES.id])).toEqual([OLIVES.id]);
      expect(personalProjectLooks()).toEqual([]);
    });
  });
});
