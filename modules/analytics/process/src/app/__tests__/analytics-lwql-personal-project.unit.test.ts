/**
 * A member's personal project over the whole app: whom authz lets in reads it by name, and whom it
 * refuses is told the project is missing, with nothing sent and no rows.
 * @see specs/lwql/query-params.feature
 * @vitest-environment node
 */
import type { LangWatchQLKeyReach } from "@langwatch/analytics-contract";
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
import type { TraceApi } from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LWQL_ACCESS_MODEL_ANSWER_TTL_MS } from "../../repositories/langwatch-ql-access-model-answer.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { MemoryLangWatchQLPlacementRepository } from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import {
  authzGranting,
  EVERY_CATALOGUE_PERMISSION,
} from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { project } from "../../services/__tests__/project.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets, TEST_SESSION_SECRET } from "./analytics-secrets.fixture.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const ORGANIZATION_ID = "org-1";
const TARGET_ORIGIN = "http://clickhouse.test:8123";
const OWNER = "user-owner";
const OTHER_MEMBER = "user-other-member";
const ADMIN = "user-admin";
const GROUP_ADMIN = "user-group-admin";
const SHARED = project("shared");
const PERSONAL = project("personal", { isPersonal: true, ownerUserId: OWNER });
const PROJECTS = [SHARED, PERSONAL];

const LET_IN = [OWNER, ADMIN, GROUP_ADMIN];
/** Whom authz lets into the personal project, itself or by their key; everyone reads the shared. */
const reads = ({ id, projectId }: { id: string; projectId: string }) =>
  projectId !== PERSONAL.id || LET_IN.includes(id.replace("key-", ""));

/** The app over one organization, with who is let in held constant. */
async function appOver() {
  const memory = MemoryAnalyticsRepositories.create();
  await memory.lwqlAccessModelAnswer.recordAnswer({
    origin: TARGET_ORIGIN,
    answer: "provisioned",
    ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
  });
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: () => Promise.resolve(false) }),
      authz: authzGranting({
        grants: () => true,
        overrides: {
          hasApiKeyPermission: ({ apiKeyId, scope }) =>
            Promise.resolve(reads({ id: apiKeyId, projectId: scope.id })),
          canBatchByIds: ({ principal, projects }) =>
            Promise.resolve({
              organizationRole:
                principal.type === "user" && principal.id === ADMIN ? "ADMIN" : "MEMBER",
              teams: new Map(),
              projects: new Map(
                projects.map(({ projectId }) => [
                  projectId,
                  principal.type !== "anonymous" && reads({ id: principal.id, projectId }),
                ]),
              ),
            }),
          // Who counts as an admin is authz's to say; a key is judged by whose it is.
          findPersonalProjectLooks: ({ principal, projectIds }) => {
            const id = principal.type === "anonymous" ? "" : principal.id.replace("key-", "");
            return Promise.resolve(new Set([ADMIN, GROUP_ADMIN].includes(id) ? projectIds : []));
          },
        },
      }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: () => Promise.resolve(PLATFORM_DEFAULT_DATA_PRIVACY),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: () => Promise.resolve(ORGANIZATION_ID),
        findOrganizationId: () => Promise.resolve(ORGANIZATION_ID),
        findById: (id) => Promise.resolve(PROJECTS.find((each) => each.id === id) ?? null),
        listByOrganization: ({ limit, projectIds }) => {
          const data = PROJECTS.filter(({ id }) => !projectIds || projectIds.includes(id));
          return Promise.resolve({ data, pagination: { page: 1, limit, total: data.length } });
        },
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
      lwqlPlacement: MemoryLangWatchQLPlacementRepository.create({ sharedOrigin: TARGET_ORIGIN }),
      langWatchQl: {
        ...memory.langWatchQl,
        admin: {
          configured: true,
          target: { url: `${TARGET_ORIGIN}/`, database: "langwatch" },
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

const SQL = "SELECT 1";
type App = Awaited<ReturnType<typeof appOver>>;

/** Each way a person names projects: a card on the shared project's board, and their own key. */
const DOORS: Readonly<
  Record<string, (input: { app: App; userId: string; projects: string[] }) => Promise<unknown>>
> = {
  card: ({ app, userId, projects }) =>
    app.executeLangWatchQL({
      project: { id: SHARED.id, lwqlKey: SHARED.lwqlKey },
      protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
      sql: SQL,
      userId,
      projects,
      telemetry: { caller: "workbench" },
    }),
  key: ({ app, userId, projects }) => {
    const reach: LangWatchQLKeyReach = {
      kind: "apiKey",
      apiKeyId: `key-${userId}`,
      userId,
      organizationId: ORGANIZATION_ID,
    };
    return app.runLangWatchQLForKey({ reach, door: "rest_api", sql: SQL, projects });
  },
};

describe.each(Object.entries(DOORS))("given a %s naming a member's personal project", (_, run) => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({
      json: async () => ({
        data: [{ one: 1 }],
        meta: [{ name: "one", type: "UInt8" }],
        statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
      }),
    });
  });

  describe("when its owner runs a statement and another member runs the same one", () => {
    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("answers the owner and refuses the other member, sending nothing for them", async () => {
      const app = await appOver();
      const projects = [PERSONAL.id];

      expect(await run({ app, userId: OWNER, projects })).toMatchObject({ rows: [{ one: 1 }] });
      const sent = queryMock.mock.calls.length;
      expect(sent).toBeGreaterThan(0);

      await expect(run({ app, userId: OTHER_MEMBER, projects })).rejects.toMatchObject({
        code: "project_not_found",
        httpStatus: 404,
      });
      expect(queryMock).toHaveBeenCalledTimes(sent);
    });
  });

  describe.each([
    ["by role", ADMIN],
    ["through a group", GROUP_ADMIN],
  ])("when an organization admin %s names it", (_how, userId) => {
    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("answers the admin", async () => {
      const app = await appOver();

      expect(await run({ app, userId, projects: [PERSONAL.id] })).toMatchObject({
        rows: [{ one: 1 }],
      });
      expect(queryMock).toHaveBeenCalled();
    });
  });

  describe("when the other member names the shared project instead", () => {
    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("answers, so the refusal is about whose project it is", async () => {
      const app = await appOver();

      expect(await run({ app, userId: OTHER_MEMBER, projects: [SHARED.id] })).toMatchObject({
        rows: [{ one: 1 }],
      });
    });
  });
});
