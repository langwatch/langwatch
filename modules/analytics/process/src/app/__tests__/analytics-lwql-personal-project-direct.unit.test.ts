/**
 * A colleague opens a member's personal project itself and runs LangWatchQL: the real tRPC door
 * and analytics app, every permission decided by the real authz engine; the store is a stand-in.
 * @see specs/lwql/query-params.feature
 * @vitest-environment node
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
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
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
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

type TestContext = { actor: { id: string } };

const ORG = "org-1";
const ORIGIN = "http://clickhouse.test:8123";
const SQL = "SELECT TraceId FROM analytics.traces LIMIT 10";
const [A, B, C] = ["user-a-analyst", "user-b-owner", "user-c-plain-member"] as const;
const PERSONAL = project("personal-b", { isPersonal: true, ownerUserId: B });
const SHARED = project("shared");
const PROJECTS = [PERSONAL, SHARED];

/** What each person holds, as authz collects it. All are ordinary members, none an admin. */
const HELD: Readonly<
  Record<string, { bindings: CollectedBinding[]; roles?: [string, string[]][] }>
> = {
  [A]: {
    bindings: [{ roleKey: "custom:analyst", scopeType: "ORGANIZATION", scopeId: ORG }],
    roles: [["analyst", ["analytics:view", "traces:view"]]],
  },
  [B]: { bindings: [{ roleKey: "admin", scopeType: "TEAM", scopeId: PERSONAL.teamId }] },
  [C]: { bindings: [{ roleKey: "member", scopeType: "TEAM", scopeId: SHARED.teamId }] },
};

const engine = new AuthzEngine();

function grantsOf(userId: string): CollectedGrants {
  const held = HELD[userId]!;
  return {
    principal: { type: "user", id: userId },
    organizationId: ORG,
    organizationRole: "MEMBER",
    isOrgMember: true,
    membershipDisabled: false,
    bindings: held.bindings,
    customRolePermissions: new Map(held.roles ?? []),
  };
}

const scopeOf = (projectId: string) => {
  const { id, teamId } = PROJECTS.find((each) => each.id === projectId)!;
  return { type: "project", id, teamId, organizationId: ORG } as const;
};

/** The real engine's answer for one person at one project, with overseer access off. */
const decide = (userId: string, permission: AuthzPermission, projectId: string) =>
  engine.decideWithCeiling({
    keyGrants: grantsOf(userId),
    ownerGrants: null,
    permission,
    scope: scopeOf(projectId),
    personalProject: projectId === PERSONAL.id ? { ownerUserId: B, isOpen: false } : null,
  });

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
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const caller = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => decide(userId, permission, projectId).allowed,
    }),
  })
    .mount(analyticsLwqlTrpcTransport, () => app)
    .createCaller({ actor: { id: userId } });
  const outcome = await caller.query({ projectId, sql: SQL }).then(
    ({ rows }) => ({ answered: true, rows, refusal: null }),
    (error: { code?: string; message: string }) => ({
      answered: false,
      rows: [],
      refusal: `${error.code}: ${error.message}`,
    }),
  );
  return { ...outcome, sentToStore: queryMock.mock.calls.length };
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

describe("given B's personal project, opened as the request's own project", () => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockImplementation(storeAnswer);
  });

  describe("when A, no admin, holds analytics:view across the organization", () => {
    it("reaches a shared project by that grant", () => {
      expect(decide(A, "analytics:view", SHARED.id)).toMatchObject({
        allowed: true,
        matchedBinding: { roleKey: "custom:analyst", scopeType: "ORGANIZATION" },
      });
    });

    it("is refused B's, where that grant does not count", () => {
      expect(decide(A, "analytics:view", PERSONAL.id)).toMatchObject({
        allowed: false,
        denialReason: "personal-project-private",
      });
    });
  });

  describe("when B queries their own project", () => {
    it("answers B's row", async () => {
      expect(await query({ userId: B, projectId: PERSONAL.id })).toEqual({
        answered: true,
        rows: [{ TraceId: "trace-in-personal-b" }],
        refusal: null,
        sentToStore: 1,
      });
    });
  });

  describe("when C, a plain member with no organization-wide grant, queries it", () => {
    it("refuses C for want of permission, sending nothing", async () => {
      expect(decide(C, "analytics:view", PERSONAL.id)).toMatchObject({
        allowed: false,
        denialReason: "no-grant",
      });
      expect(await query({ userId: C, projectId: PERSONAL.id })).toMatchObject({
        answered: false,
        refusal: expect.stringMatching(/^(UNAUTHORIZED|FORBIDDEN)/),
        sentToStore: 0,
      });
    });

    it("answers C on the shared project", async () => {
      expect(await query({ userId: C, projectId: SHARED.id })).toMatchObject({
        answered: true,
        rows: [{ TraceId: "trace-in-shared" }],
      });
    });
  });
});
