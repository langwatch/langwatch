/**
 * Every LangWatchQL door reaches the one placement gate, and a routed project's key-map row is
 * written through the LangWatchQL admin target only (ADR-200). Each run is counted by where it ran.
 * Spec: specs/lwql/isolation.feature, modules/dashboard/specs/dashboards-telemetry.feature
 * @vitest-environment node
 */
import type { LangWatchQLKeyReach } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import { resolveRequestBound } from "@langwatch/plans";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnalyticsSessionsRepository } from "../../repositories/analytics-sessions.repository.ts";
import { LWQL_ACCESS_MODEL_ANSWER_TTL_MS } from "../../repositories/langwatch-ql-access-model-answer.repository.ts";
import type { ClickHouseAdminStatements } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { MemoryLangWatchQLPlacementRepository } from "../../repositories/memory/memory.langwatch-ql-placement.repository.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets, TEST_SESSION_SECRET } from "./analytics-secrets.fixture.ts";
import { EVERY_CATALOGUE_PERMISSION } from "./analytics.fixture.ts";

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: () => ({ query: queryMock, close: async () => undefined }),
}));

const ORGANIZATION_ID = "org-routed";
const ROUTED = "project-routed";
const SHARED = "project-shared";
/** One project per organisation: a key door with no project named reads every one it may. */
const ORGANIZATION_OF: Readonly<Record<string, string>> = {
  [ROUTED]: ORGANIZATION_ID,
  [SHARED]: "org-shared",
};
/** The LangWatchQL server's origin, as the admin target below names it. */
const TARGET_ORIGIN = "http://clickhouse.test:8123";

function project(id: string): Project {
  return {
    id,
    name: id,
    slug: id,
    apiKey: `legacy-${id}`,
    lwqlKey: `lwql-${id}`,
    teamId: `team-${id}`,
    language: "en",
    framework: "other",
    kind: "application",
    firstMessage: false,
    integrated: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: {},
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
  };
}

const keyFor = (projectId: string): LangWatchQLKeyReach => ({
  kind: "apiKey",
  apiKeyId: `key-${projectId}`,
  userId: null,
  organizationId: ORGANIZATION_OF[projectId] ?? ORGANIZATION_ID,
  resolvedProject: { id: projectId, teamId: `team-${projectId}` },
});

/** The origin the memory placement gives `project-routed`, its own server. */
const ROUTED_ORIGIN = `http://${ROUTED}.memory.invalid:8123`;

/**
 * The app with a provisioned identity and admin seam: `project-routed` on its own ClickHouse,
 * `project-shared` on the LangWatchQL server, whose access model is answered provisioned. A
 * private server's answer is held only when `routedAnswer` names it; otherwise it is probed.
 */
async function appOver({
  routedAnswer,
  routedPrivately = false,
  readerOnly = false,
  environment = {},
}: {
  routedAnswer?: "provisioned";
  /** A process holding only the reader's URL: the admin target, no statements to send. */
  readerOnly?: boolean;
  /** Sends `project-routed` to its own ClickHouse through the router, signing in as its reader. */
  routedPrivately?: boolean;
  environment?: Readonly<Record<string, string>>;
} = {}) {
  const inserts: Parameters<ClickHouseAdminStatements["insert"]>[0][] = [];
  const admin: ClickHouseAdminStatements = {
    command: () => Promise.resolve(),
    rows: () => Promise.resolve([]),
    insert: (input) => {
      inserts.push(input);
      return Promise.resolve();
    },
  };
  const resolveSession = vi.fn<AnalyticsSessionsRepository["resolve"]>(() =>
    Promise.reject(new Error("a tenant's routed client was asked for")),
  );
  const memory = MemoryAnalyticsRepositories.create();
  await memory.lwqlAccessModelAnswer.recordAnswer({
    origin: TARGET_ORIGIN,
    answer: "provisioned",
    ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
  });
  if (routedAnswer) {
    await memory.lwqlAccessModelAnswer.recordAnswer({
      origin: `private:${ROUTED_ORIGIN}:${ROUTED}:postgres`,
      answer: routedAnswer,
      ttlMs: LWQL_ACCESS_MODEL_ANSWER_TTL_MS,
    });
  }
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: () => Promise.resolve(false) }),
      authz: createApiFixture<AuthzApi>({
        hasApiKeyPermission: () => Promise.resolve(true),
        can: () => Promise.resolve(true),
        recordPersonalProjectLooks: () => Promise.resolve(),
        canBatchPermissionsByIds: ({ permissions, teams, projects }) =>
          Promise.resolve({
            organizationRole: null,
            byPermission: new Map(
              permissions.map((permission) => [
                permission,
                {
                  teams: new Map(teams.map(({ teamId }) => [teamId, true])),
                  projects: new Map(projects.map(({ projectId }) => [projectId, true])),
                },
              ]),
            ),
          }),
      }),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: () => Promise.resolve(PLATFORM_DEFAULT_DATA_PRIVACY),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: () => Promise.resolve(ORGANIZATION_ID),
        findById: (id) => Promise.resolve([ROUTED, SHARED].includes(id) ? project(id) : null),
        listByOrganization: ({ organizationId, limit }) =>
          Promise.resolve({
            data: [ROUTED, SHARED]
              .filter((id) => ORGANIZATION_OF[id] === organizationId)
              .map((id) => project(id)),
            pagination: { page: 1, limit, total: 1 },
          }),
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
      sessions: { resolve: resolveSession },
      lwqlPlacement: MemoryLangWatchQLPlacementRepository.create({
        routedTenants: [ROUTED],
        sharedOrigin: TARGET_ORIGIN,
      }),
      langWatchQl: {
        ...memory.langWatchQl,
        ...(routedPrivately
          ? {
              routeTenantSet: ({ tenantIds }: { tenantIds: readonly string[] }) =>
                Promise.resolve(
                  tenantIds.includes(ROUTED)
                    ? {
                        kind: "private" as const,
                        organizationId: ORGANIZATION_ID,
                        url: `${ROUTED_ORIGIN}/langwatch`,
                      }
                    : { kind: "shared" as const },
                ),
            }
          : {}),
        admin: {
          configured: true,
          target: { url: "http://clickhouse.test:8123/", database: "langwatch" },
          statements: readerOnly ? null : admin,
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
      ...environment,
    }),
  });
  return { app, inserts, resolveSession };
}

function codeOf(run: Promise<unknown>): Promise<string> {
  return run.then(
    () => "answered",
    (error: unknown) =>
      error instanceof Error && "code" in error ? String(error.code) : String(error),
  );
}

const SQL = "SELECT 1";
const PROTECTIONS = { catalogue: EVERY_CATALOGUE_PERMISSION };

/** What each door answers for one project: a refusal's code, or `answered`. */
async function everyDoorFor({
  projectId,
  routedAnswer,
  readerOnly,
}: {
  projectId: string;
  routedAnswer?: "provisioned";
  readerOnly?: boolean;
}) {
  const { app } = await appOver({ routedAnswer, readerOnly });
  const reach = keyFor(projectId);
  const project = { id: projectId, lwqlKey: `lwql-${projectId}` };
  const run = (caller: "workbench" | "saved_chart") =>
    codeOf(
      app.executeLangWatchQL({
        project,
        protections: PROTECTIONS,
        sql: SQL,
        telemetry: { caller },
      }),
    );
  return {
    api: await codeOf(app.runLangWatchQLForKey({ reach, door: "rest_api", sql: SQL })),
    cli: await codeOf(app.runLangWatchQLForKey({ reach, door: "cli", sql: SQL })),
    workbench: await run("workbench"),
    savedChart: await run("saved_chart"),
    pass: await codeOf(
      app.executeLangWatchQLPass({
        project,
        protections: PROTECTIONS,
        sql: SQL,
        pass: { kind: "probe" },
        isInstantEvalsEnabled: false,
      }),
    ),
  };
}

describe("AnalyticsModule LangWatchQL doors", () => {
  describe("when each door runs a query for an organisation routed to its own ClickHouse", () => {
    /** @scenario "Every LangWatchQL entry point passes the gate" */
    it("refuses lwql_not_provisioned at every door where its server shows a row to the reader, sending only the probe", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValue({
        json: async () => ({ data: [{ visible: 1 }], meta: [], statistics: {} }),
      });

      expect(await everyDoorFor({ projectId: ROUTED })).toEqual({
        api: "lwql_not_provisioned",
        cli: "lwql_not_provisioned",
        workbench: "lwql_not_provisioned",
        savedChart: "lwql_not_provisioned",
        pass: "lwql_not_provisioned",
      });
      const sent = queryMock.mock.calls.map(([request]) => String(request.query));
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.every((query) => query.startsWith("SELECT 1 AS visible FROM traces"))).toBe(true);
    });

    /** @scenario "A routed organisation whose server is provisioned is answered on its own server" */
    it("answers at every door once its server is held provisioned", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValue({
        json: async () => ({
          data: [{ one: 1 }],
          meta: [{ name: "one", type: "UInt8" }],
          statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
        }),
      });

      expect(await everyDoorFor({ projectId: ROUTED, routedAnswer: "provisioned" })).toEqual({
        api: "answered",
        cli: "answered",
        workbench: "answered",
        savedChart: "answered",
        pass: "answered",
      });
    });
  });

  describe("when each door runs a query for a shared project on the LangWatchQL server", () => {
    /** @scenario "Every LangWatchQL entry point passes the gate" */
    it("admits it at every door, so the refusal above is the gate's and not the fixture's", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValue({
        json: async () => ({
          data: [{ one: 1 }],
          meta: [{ name: "one", type: "UInt8" }],
          statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
        }),
      });

      expect(await everyDoorFor({ projectId: SHARED })).toEqual({
        api: "answered",
        cli: "answered",
        workbench: "answered",
        savedChart: "answered",
        pass: "answered",
      });
      expect(queryMock).toHaveBeenCalledTimes(5);
    });
  });
});

describe("AnalyticsModule LangWatchQL in a reader-only process", () => {
  /** @scenario "A reader-only process keeps LangWatchQL and never calls its absent admin" */
  it("admits a shared project at every door on the worker's stored answer", async () => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({
      json: async () => ({
        data: [{ one: 1 }],
        meta: [{ name: "one", type: "UInt8" }],
        statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
      }),
    });

    expect(await everyDoorFor({ projectId: SHARED, readerOnly: true })).toEqual({
      api: "answered",
      cli: "answered",
      workbench: "answered",
      savedChart: "answered",
      pass: "answered",
    });
  });

  /** @scenario "A reader-only process keeps LangWatchQL and never calls its absent admin" */
  it("leaves the key-map row to the worker instead of calling the absent admin", async () => {
    const { app, inserts } = await appOver({ readerOnly: true });

    await expect(app.syncLwqlKeyMapRow({ projectId: SHARED })).resolves.toBeUndefined();
    expect(inserts).toEqual([]);
  });
});

describe("AnalyticsModule LangWatchQL on an organisation's own ClickHouse", () => {
  const PASSWORD_VARIABLE = `LWQL_PRIVATE_READER_PASSWORD__label__${ORGANIZATION_ID}`;

  async function apiDoorWith(environment: Readonly<Record<string, string>>) {
    queryMock.mockReset();
    queryMock.mockResolvedValue({
      json: async () => ({
        data: [{ one: 1 }],
        meta: [{ name: "one", type: "UInt8" }],
        statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
      }),
    });
    const { app } = await appOver({
      routedAnswer: "provisioned",
      routedPrivately: true,
      environment,
    });
    return codeOf(app.runLangWatchQLForKey({ reach: keyFor(ROUTED), door: "rest_api", sql: SQL }));
  }

  /** @scenario "Without its own password a private reader falls back to the key pepper and warns" */
  it("answers with the reader derived from the key pepper where no password variable is set", async () => {
    expect(await apiDoorWith({})).toBe("answered");
  });

  /** @scenario "A blank or doubled private reader password is refused, never derived" */
  it("refuses the organisation's runs when its password variable is set but empty", async () => {
    expect(await apiDoorWith({ [PASSWORD_VARIABLE]: "" })).toBe("lwql_unavailable");
    expect(queryMock).not.toHaveBeenCalled();
  });
});

describe("AnalyticsModule LangWatchQL run counter", () => {
  let metrics: RecordingMeterProvider;
  const ANSWER = {
    json: async () => ({
      data: [{ one: 1 }],
      meta: [{ name: "one", type: "UInt8" }],
      statistics: { elapsed: 0, rows_read: 1, bytes_read: 1 },
    }),
  };
  const OVER_MEMORY = Object.assign(
    new Error(
      "Code: 241. DB::Exception: Memory limit (for query) exceeded. (MEMORY_LIMIT_EXCEEDED)",
    ),
    { code: "241", type: "MEMORY_LIMIT_EXCEEDED" },
  );

  beforeEach(() => {
    metrics = createRecordingMeterProvider();
    metrics.install();
  });

  afterEach(() => {
    metrics.uninstall();
  });

  /**
   * Each door's run for one project, its ClickHouse answering or refusing as `reply` says. A 0
   * write starts a series and counts no run.
   */
  async function countedFor({
    projectId,
    reply,
  }: {
    projectId: string;
    reply: "answers" | "exceeds memory";
  }): Promise<Record<string, unknown>[]> {
    queryMock.mockReset();
    if (reply === "answers") queryMock.mockResolvedValue(ANSWER);
    else queryMock.mockRejectedValue(OVER_MEMORY);
    const { app } = await appOver({ routedAnswer: "provisioned", routedPrivately: true });
    const project = { id: projectId, lwqlKey: `lwql-${projectId}` };
    await codeOf(
      app.runLangWatchQLForKey({ reach: keyFor(projectId), door: "rest_api", sql: SQL }),
    );
    await codeOf(
      app.executeLangWatchQL({
        project,
        protections: PROTECTIONS,
        sql: SQL,
        telemetry: { caller: "workbench" },
      }),
    );
    return metrics.recorded
      .filter(({ instrument, value }) => instrument === "lwql_queries_total" && value !== 0)
      .map(({ attributes }) => attributes);
  }

  /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
  it("counts a run on an organisation's own ClickHouse under target private, at every door", async () => {
    expect(await countedFor({ projectId: ROUTED, reply: "answers" })).toEqual([
      { caller: "rest_api", outcome: "ok", target: "private" },
      { caller: "workbench", outcome: "ok", target: "private" },
    ]);
  });

  /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
  it("counts a memory refusal on an organisation's own ClickHouse under private, never shared", async () => {
    expect(await countedFor({ projectId: ROUTED, reply: "exceeds memory" })).toEqual([
      { caller: "rest_api", outcome: "query_memory_exceeded", target: "private" },
      { caller: "workbench", outcome: "query_memory_exceeded", target: "private" },
    ]);
  });

  /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
  it("counts a statement the policy refuses on an organisation's own ClickHouse under private", async () => {
    queryMock.mockReset();
    const { app } = await appOver({ routedAnswer: "provisioned", routedPrivately: true });
    const refused = "SELECT * FROM system.tables";

    const code = await codeOf(
      app.runLangWatchQLForKey({ reach: keyFor(ROUTED), door: "rest_api", sql: refused }),
    );

    expect(code).toMatch(/^lwql_/);
    expect(queryMock).not.toHaveBeenCalled();
    expect(
      metrics.recorded
        .filter(({ instrument, value }) => instrument === "lwql_queries_total" && value !== 0)
        .map(({ attributes }) => attributes),
    ).toEqual([{ caller: "rest_api", outcome: code, target: "private" }]);
  });

  /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
  it("counts a run on the shared ClickHouse under target shared", async () => {
    expect(await countedFor({ projectId: SHARED, reply: "answers" })).toEqual([
      { caller: "rest_api", outcome: "ok", target: "shared" },
      { caller: "workbench", outcome: "ok", target: "shared" },
    ]);
  });

  /** @scenario "Telemetry: a query is counted by the ClickHouse it ran on" */
  it("counts a memory refusal on the shared ClickHouse under target shared", async () => {
    expect(await countedFor({ projectId: SHARED, reply: "exceeds memory" })).toEqual([
      { caller: "rest_api", outcome: "query_memory_exceeded", target: "shared" },
      { caller: "workbench", outcome: "query_memory_exceeded", target: "shared" },
    ]);
  });
});

describe("AnalyticsModule.syncLwqlKeyMapRow", () => {
  describe("given a project whose organisation is routed to its own ClickHouse", () => {
    /** @scenario "A routed project's key-map row is written only to the LangWatchQL server" */
    it("writes the row through the LangWatchQL admin target and never asks for the tenant's client", async () => {
      const { app, inserts, resolveSession } = await appOver();

      await app.syncLwqlKeyMapRow({ projectId: ROUTED });

      expect(
        inserts.map(({ table, rows }) => ({ table, tenants: rows.map((r) => r.TenantId) })),
      ).toEqual([{ table: "langwatch.lwql_api_key_tenant_map", tenants: [ROUTED] }]);
      expect(resolveSession).not.toHaveBeenCalled();
    });
  });
});
