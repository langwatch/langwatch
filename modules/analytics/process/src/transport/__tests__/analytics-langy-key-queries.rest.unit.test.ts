/**
 * Which REST requests a Langy session key's query is recorded for, over the real analytics
 * application and the memory record. The key reach is bound as the API process binds it.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 * @vitest-environment node
 */
import {
  langWatchQLKeyDoor,
  langWatchQLKeyReach,
  type AnalyticsFeedbacksResult,
  type AnalyticsTable,
  type AnalyticsTimeseriesInput,
  type AnalyticsTimeseriesResult,
  type AnalyticsTopDocumentsResult,
  type LangWatchQLKeyReach,
} from "@langwatch/analytics-contract";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import type { Actor } from "@langwatch/authorization";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { analyticsTestSecrets } from "../../app/__tests__/analytics-secrets.fixture.ts";
import { AnalyticsModule } from "../../app/analytics.app.ts";
import { analyticsTestAuthz } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import {
  AnalyticsRepository,
  type AnalyticsTimeseriesQuery,
} from "../../repositories/analytics.repository.ts";
import { MemoryAnalyticsLangyKeyQueryRepository } from "../../repositories/memory/memory.analytics-langy-key-query.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { analyticsLegacyRest } from "../analytics-legacy.rest.ts";
import { analyticsRest, analyticsTimeseriesCaller } from "../analytics.rest.ts";
import { queryRest } from "../query.rest.ts";

const PROJECT_ID = "project-langy-queries";
const API_KEY: Actor = { type: "api_key", id: "key-langy" };
const LANGY_KEY: LangWatchQLKeyReach = {
  kind: "apiKey",
  apiKeyId: "key-langy",
  userId: "user-1",
  organizationId: "organization-1",
  resolvedProject: { id: PROJECT_ID, teamId: "team-1" },
  isLangySessionKey: true,
};

const answered: AnalyticsTimeseriesResult = { previousPeriod: [], currentPeriod: [] };

class RecordingRepository extends AnalyticsRepository {
  /** Runs inside each timeseries read, before it answers. */
  during: () => void = () => {};

  tableFor(_input: AnalyticsTimeseriesInput): AnalyticsTable {
    return "trace_summaries";
  }

  runTimeseries(_query: AnalyticsTimeseriesQuery): Promise<AnalyticsTimeseriesResult> {
    this.during();
    return Promise.resolve(answered);
  }

  findFeedbackEvents(): Promise<AnalyticsFeedbacksResult> {
    return Promise.resolve({ events: [] });
  }

  async findFeedbackEventsPage() {
    return { rows: [], hasMore: false };
  }

  findTopDocuments(): Promise<AnalyticsTopDocumentsResult> {
    return Promise.resolve({ topDocuments: [], totalUniqueDocuments: 0 });
  }
}

async function doors() {
  const record = MemoryAnalyticsLangyKeyQueryRepository.create();
  const analytics = new RecordingRepository();
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: () => Promise.resolve(false),
      }),
      authz: analyticsTestAuthz(),
      dataPrivacy: createApiFixture<DataPrivacyApi>(),
      projects: createApiFixture<ProjectApi>({
        findById: (id) => Promise.resolve({ id, kind: "application" } as Project),
      }),
      plans: createApiFixture<EntitlementApi>(),
      traces: createApiFixture<TraceApi>({
        findProjectsHoldingRemovedTraces: () => Promise.resolve([]),
      }),
      retention: createApiFixture<DataRetentionApi>({
        getPlatformDefaultRetentionDays: () => 30,
      }),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: {
      ...MemoryAnalyticsRepositories.create(),
      analytics,
      langyKeyQueries: record,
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
        aggregateMaxMembers: void 0,
        installMethod: void 0,
      },
      tenantAnalyticsConcurrency: 4,
      publicBaseUrl: "https://app.langwatch.test",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: analyticsTestSecrets(),
  });

  const caller = { actor: API_KEY, scope: { tier: "project" as const, id: PROJECT_ID } };
  const admit = () => caller;
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: { authenticate: admit, identify: admit },
  });
  // The query door's key resolves its organization and fans out from there.
  const organizationCaller = {
    actor: API_KEY,
    scope: { tier: "organization" as const, id: "organization-1" },
  };
  const organizationRuntime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: { authenticate: () => organizationCaller, identify: () => organizationCaller },
  });
  const mounted = {
    timeseries: runtime.mount(analyticsRest.router(), {
      app: () => app,
      onError: canonicalErrorResponse,
      middlewareContext: [
        bindMiddlewareContext(analyticsTimeseriesCaller, () => ({ keyReach: LANGY_KEY })),
      ],
    }),
    query: organizationRuntime.mount(queryRest.router(), {
      app: () => app,
      onError: canonicalErrorResponse,
      middlewareContext: [
        bindMiddlewareContext(langWatchQLKeyReach, () => LANGY_KEY),
        bindMiddlewareContext(langWatchQLKeyDoor, () => "rest_api" as const),
      ],
    }),
    legacy: runtime.mount(analyticsLegacyRest.router(), {
      app: () => app,
      onError: canonicalErrorResponse,
    }),
  };

  const post = async (
    door: keyof typeof mounted,
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ) => {
    const response = await mounted[door].fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      }),
    );
    const answer = (await response.json()) as { code?: string };
    return { status: response.status, code: answer.code };
  };
  const recorded = async () =>
    (await record.entriesOf({ apiKeyIds: ["key-langy"] }))
      .get("key-langy")
      ?.entries.map(({ state }) => state) ?? [];

  return { app, analytics, post, recorded };
}

const timeseries: Omit<AnalyticsTimeseriesInput, "projectId"> = {
  startDate: Date.UTC(2026, 0, 1),
  endDate: Date.UTC(2026, 0, 2),
  timeZone: "UTC",
  filters: {},
  series: [{ metric: "metadata.trace_id", aggregation: "cardinality" }],
};

describe("given a Langy session key", () => {
  describe("when it sends one request to the query door and one to the timeseries route", () => {
    /** @scenario "Each request at the query door and the timeseries route is recorded once" */
    it("records exactly one query for each", async () => {
      const { post, recorded } = await doors();

      expect(await post("timeseries", "/api/analytics/timeseries", timeseries)).toMatchObject({
        status: 200,
      });
      expect(await recorded()).toEqual(["ok"]);

      // The query door runs over no ClickHouse here, so its one query ends failed.
      await post("query", "/api/v1/query", { sql: "SELECT 1" });
      expect((await recorded()).toSorted()).toEqual(["failed", "ok"]);
    });
  });

  describe("when its timeseries request is aborted while the read runs", () => {
    /** @scenario "An aborted query is never marked as ended" */
    it("leaves the query recorded as started", async () => {
      const { analytics, post, recorded } = await doors();
      const abort = new AbortController();
      analytics.during = () => abort.abort();

      await post("timeseries", "/api/analytics/timeseries", timeseries, abort.signal).catch(
        () => 0,
      );

      expect(await recorded()).toEqual(["started"]);
    });
  });

  describe("when it sends a body the route refuses as malformed", () => {
    /** @scenario "A request refused before it runs is not recorded" */
    it("records nothing at either route", async () => {
      const { post, recorded } = await doors();

      const refused = { status: 422, code: "validation_error" };
      expect(await post("timeseries", "/api/analytics/timeseries", { series: "none" })).toEqual(
        refused,
      );
      expect(await post("query", "/api/v1/query", { sql: 7 })).toEqual(refused);

      expect(await recorded()).toEqual([]);
    });
  });
});

describe("given a timeseries read from a dashboard widget or the legacy path", () => {
  /** @scenario "A dashboard widget read and the legacy analytics path are not recorded" */
  it("records nothing", async () => {
    const { app, post, recorded } = await doors();

    await app.getTimeseries({ ...timeseries, projectId: PROJECT_ID });
    expect(await post("legacy", "/api/analytics", timeseries)).toMatchObject({ status: 200 });

    expect(await recorded()).toEqual([]);
  });
});
