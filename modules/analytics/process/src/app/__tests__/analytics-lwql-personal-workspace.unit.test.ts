/**
 * LangWatchQL on a project in a personal workspace: the real tRPC door and analytics app, every
 * permission decided by the real authz engine; the store is a stand-in.
 * @see modules/authz/specs/permission-resolution.feature
 * @vitest-environment node
 */
import { SessionReader } from "@langwatch/api/hosting";
import { TrpcHost } from "@langwatch/api/trpc";
import type { AuthzPermission } from "@langwatch/authorization";
import {
  AuthzEngine,
  type CollectedBinding,
  type CollectedGrants,
} from "@langwatch/authz-contract";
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

import { LWQL_ACCESS_MODEL_ANSWER_TTL_MS } from "../../repositories/langwatch-ql-access-model-answer.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { MemoryLangWatchQLPlacementRepository } from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { authzGranting } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { project } from "../../services/__tests__/project.fixture.ts";
import { analyticsLwqlTrpcTransport } from "../../transport/analytics-lwql.trpc.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets, TEST_SESSION_SECRET } from "./analytics-secrets.fixture.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const ORG = "org-1";
const ORIGIN = "http://clickhouse.test:8123";
const SQL = "SELECT TraceId FROM analytics.traces LIMIT 10";
const ANALYST = "user-analyst";
const GROUP_ANALYST = "user-analyst-by-group";
const OWNER = "user-owner";
const ADMIN = "user-admin";
const PERSONAL = project("personal", { isPersonal: true, ownerUserId: OWNER });
const SHARED = project("shared");
const PROJECTS = [PERSONAL, SHARED];

const organizationWide = (roleKey: CollectedBinding["roleKey"], viaGroupId: string | null = null) =>
  ({ roleKey, scopeType: "ORGANIZATION", scopeId: ORG, viaGroupId }) as const;

/** What each person holds, as authz collects it; ordinary members, the admin by grant alone. */
const HELD: Readonly<Record<string, CollectedBinding>> = {
  [ANALYST]: organizationWide("custom:analyst"),
  [GROUP_ANALYST]: organizationWide("custom:analyst", "group-1"),
  [OWNER]: { roleKey: "admin", scopeType: "TEAM", scopeId: PERSONAL.teamId },
  [ADMIN]: organizationWide("admin"),
};

const engine = new AuthzEngine();

function grantsOf(userId: string): CollectedGrants {
  return {
    principal: { type: "user", id: userId },
    organizationId: ORG,
    organizationRole: "MEMBER",
    isOrgMember: true,
    membershipDisabled: false,
    bindings: [HELD[userId]!],
    customRolePermissions: new Map([["analyst", ["analytics:view", "traces:view"]]]),
  };
}

/** The scope as authz resolves it from the project's own rows. */
const scopeOf = (projectId: string) => {
  const { id, teamId, isPersonal } = PROJECTS.find((each) => each.id === projectId)!;
  return { type: "project", id, teamId, organizationId: ORG, isPersonal } as const;
};

/** Overseer access to the organization's personal projects; each test says which (ADR-272). */
let isOverseen = false;

/** The real engine's answer for one person at one project. */
const decide = (userId: string, permission: AuthzPermission, projectId: string) => {
  const scope = scopeOf(projectId);
  return engine.decideWithCeiling({
    keyGrants: grantsOf(userId),
    ownerGrants: null,
    permission,
    scope,
    personalProject: scope.isPersonal ? { ownerUserId: OWNER, isOpen: isOverseen } : null,
  });
};

/** The real app; its authz peer answers through the real engine alone. */
async function appOver() {
  const memory = MemoryAnalyticsRepositories.create();
  await memory.lwqlAccessModelAnswer.recordAnswer({
    origin: ORIGIN,
    answer: "provisioned",
    ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
  });
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: (flag) => Promise.resolve(flag === "release_lwql_workbench"),
      }),
      authz: authzGranting({
        grants: ({ principal, permission, scope }) => {
          if (principal.type !== "user" || scope.type !== "project") return false;
          return decide(principal.id, permission, scope.id).allowed;
        },
        overrides: {
          getScope: ({ projectId }) => Promise.resolve(scopeOf(projectId!)),
          hasPermission: ((input: {
            userId: string;
            permission: AuthzPermission;
            projectId: string;
          }) =>
            Promise.resolve(
              decide(input.userId, input.permission, input.projectId).allowed,
            )) as never,
        },
      }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: () => Promise.resolve(PLATFORM_DEFAULT_DATA_PRIVACY),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: () => Promise.resolve(ORG),
        findOrganizationId: () => Promise.resolve(ORG),
        findById: (id) => Promise.resolve(PROJECTS.find((each) => each.id === id) ?? null),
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

/** `analytics.lwql.query` as one signed-in person calls it on the project they opened. */
async function query({ userId, projectId }: { userId: string; projectId: string }) {
  const app = await appOver();
  const host = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId }) }),
    authz: {
      ...testAuthorizeDefaults,
      getDecision: async ({ userId: asked, permission, scope }) => ({
        permitted: decide(asked, permission, scope.id).allowed,
        organizationRole: "MEMBER",
      }),
      getProjectAnyDecision: () => Promise.reject(new Error("not asked by this route")),
      checkScopeLineage: async () => ({ kind: "consistent" }),
    },
  });
  host.mount(analyticsLwqlTrpcTransport, () => app);
  const request = new Request(`http://api.test${TrpcHost.path}/analytics.lwql.query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, sql: SQL }),
  });
  const response = await fetchRequestHandler({
    endpoint: TrpcHost.path,
    req: request,
    router: host.router,
    createContext: () => host.context({ request }),
  });
  return {
    status: response.status,
    body: await response.json(),
    sentToStore: queryMock.mock.calls.length,
  };
}

/** One row per project, handed out only to a statement run as that project. */
function storeAnswer({ query: statement }: { query: string }) {
  const rows = PROJECTS.filter(({ id }) => statement.includes(`lwql:project=${id}'`)).map(
    ({ id }) => ({ TraceId: `trace-in-${id}` }),
  );
  return Promise.resolve({
    json: async () => ({
      data: rows,
      meta: [{ name: "TraceId", type: "String" }],
      statistics: { elapsed: 0, rows_read: rows.length, bytes_read: 1 },
    }),
  });
}

describe("given a project in someone's personal workspace, opened as the request's own", () => {
  beforeEach(() => {
    isOverseen = false;
    queryMock.mockReset();
    queryMock.mockImplementation(storeAnswer);
  });

  describe.each([
    ["directly", ANALYST],
    ["through a group", GROUP_ANALYST],
  ])("when a non-admin holds analytics:view organization-wide %s", (_how, userId) => {
    /** @scenario "An organization-wide role stops at a personal workspace" */
    it("refuses them there, sending nothing to the store", async () => {
      const { status, body, sentToStore } = await query({ userId, projectId: PERSONAL.id });

      expect({ status, sentToStore }).toEqual({ status: 403, sentToStore: 0 });
      expect(body).not.toHaveProperty("result");
    });

    it("refuses them there with overseer access on as well", async () => {
      isOverseen = true;

      expect(await query({ userId, projectId: PERSONAL.id })).toMatchObject({
        status: 403,
        sentToStore: 0,
      });
    });

    /** @scenario "An organization-wide role stops at a personal workspace" */
    it("answers them on a shared project", async () => {
      expect(await query({ userId, projectId: SHARED.id })).toMatchObject({
        status: 200,
        body: { result: { data: { rows: [{ TraceId: "trace-in-shared" }] } } },
      });
    });
  });

  it("refuses an organization admin while overseer access is off", async () => {
    expect(await query({ userId: ADMIN, projectId: PERSONAL.id })).toMatchObject({
      status: 403,
      sentToStore: 0,
    });
  });

  it.each([
    ["its owner", OWNER, false],
    ["its owner, with overseer access on", OWNER, true],
    ["an organization admin, with overseer access on", ADMIN, true],
  ])("answers %s", async (_who, userId, isOn) => {
    isOverseen = isOn;
    expect(await query({ userId, projectId: PERSONAL.id })).toMatchObject({
      status: 200,
      body: { result: { data: { rows: [{ TraceId: "trace-in-personal" }] } } },
      sentToStore: 1,
    });
  });
});
