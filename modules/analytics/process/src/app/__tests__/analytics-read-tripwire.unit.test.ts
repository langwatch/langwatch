/**
 * The ADR-034 read tripwire is the feature-flag peer's answer, asked of the project: where
 * it is on the legacy table is read beside the routed one, and the routed result still wins.
 * A series read with no proof on an aggregate is refused before any read (ADR-177 v4.15).
 * @vitest-environment node
 */
import type {
  AnalyticsFeedbacksResult,
  AnalyticsTable,
  AnalyticsTimeseriesInput,
  AnalyticsTimeseriesResult,
  AnalyticsTopDocumentsResult,
} from "@langwatch/analytics-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi, FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { analyticsProof } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import {
  AnalyticsRepository,
  type AnalyticsTimeseriesQuery,
} from "../../repositories/analytics.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { authzGranting } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";

const PROJECT_ID = "project-tripwire";
const TRIPWIRE_FLAG = "release_event_sourced_analytics_read_tripwire";

const routedResult: AnalyticsTimeseriesResult = {
  previousPeriod: [],
  currentPeriod: [{ date: "2026-01-01", "0/performance.total_cost/sum": 50 }],
};
const legacyResult: AnalyticsTimeseriesResult = {
  previousPeriod: [],
  currentPeriod: [{ date: "2026-01-01", "0/performance.total_cost/sum": 100 }],
};

/** Routes every read to the rollup and answers per table, remembering which tables were read. */
class TableRecordingRepository extends AnalyticsRepository {
  readonly tablesRead: AnalyticsTable[] = [];

  tableFor(_input: AnalyticsTimeseriesInput): AnalyticsTable {
    return "trace_analytics_rollup";
  }

  runTimeseries(query: AnalyticsTimeseriesQuery): Promise<AnalyticsTimeseriesResult> {
    this.tablesRead.push(query.table);

    return Promise.resolve(query.table === "trace_analytics_rollup" ? routedResult : legacyResult);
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

async function harness(tripwireOn: boolean, { kind = "application" }: { kind?: string } = {}) {
  const flagReads: { key: string; target: FeatureFlagTarget }[] = [];
  const repository = new TableRecordingRepository();
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: (key, target) => {
          flagReads.push({ key, target });

          return Promise.resolve(key === TRIPWIRE_FLAG && tripwireOn);
        },
      }),
      authz: authzGranting({
        grants: () => true,
        overrides: {
          authorizeInternal: async ({ projectId }) => analyticsProof({ projectId }),
        },
      }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: async () => PLATFORM_DEFAULT_DATA_PRIVACY,
        getResolvedForProjects: async () => PLATFORM_DEFAULT_DATA_PRIVACY,
      }),
      projects: createApiFixture<ProjectApi>({
        findById: (id) => Promise.resolve({ id, kind } as Project),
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
    repositories: { ...MemoryAnalyticsRepositories.create(), analytics: repository },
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
    secrets: analyticsTestSecrets(),
  });

  return { app, repository, flagReads };
}

const timeseriesInput: AnalyticsTimeseriesInput = {
  projectId: PROJECT_ID,
  startDate: Date.UTC(2026, 0, 1),
  endDate: Date.UTC(2026, 0, 2),
  filters: {},
  series: [{ metric: "performance.total_cost", aggregation: "sum" }],
  timeZone: "Europe/Amsterdam",
};

describe("AnalyticsModule.getTimeseries read tripwire", () => {
  describe("given the tripwire flag is on for the project", () => {
    /** @scenario "A project with the read tripwire on is also read from the legacy table" */
    it("reads the legacy table beside the routed one and returns the routed result", async () => {
      const { app, repository, flagReads } = await harness(true);

      const result = await app.getTimeseries(timeseriesInput);

      expect(repository.tablesRead.toSorted()).toEqual([
        "trace_analytics_rollup",
        "trace_summaries",
      ]);
      expect(result).toEqual(routedResult);
      expect(flagReads).toEqual([
        { key: TRIPWIRE_FLAG, target: { kind: "project", projectId: PROJECT_ID } },
      ]);
    });
  });

  describe("given the tripwire flag is on for an aggregate read under a member's grant", () => {
    /** @scenario "An aggregate's series is not compared with the legacy tables" */
    it("reads only the routed table, since the legacy tables read the aggregate alone", async () => {
      const { app, repository } = await harness(true);

      const result = await app.getTimeseries(timeseriesInput, {
        authorization: analyticsProof({
          projectId: PROJECT_ID,
          shared: [{ projectId: "project-member", from: Date.UTC(2025, 11, 1) }],
        }),
      });

      expect(repository.tablesRead).toEqual(["trace_analytics_rollup"]);
      expect(result).toEqual(routedResult);
    });
  });

  describe("given the tripwire flag is off for the project", () => {
    /** @scenario "A project with the read tripwire off is read only from the routed table" */
    it("reads only the routed table", async () => {
      const { app, repository } = await harness(false);

      const result = await app.getTimeseries(timeseriesInput);

      expect(repository.tablesRead).toEqual(["trace_analytics_rollup"]);
      expect(result).toEqual(routedResult);
    });
  });

  describe("given an aggregate read with no proof, as a scheduled report or a graph alert reads", () => {
    /** @scenario "A scheduled report or a graph alert on an aggregate is refused by name" */
    it("refuses because the project is an aggregate and reads no series", async () => {
      const { app, repository } = await harness(false, { kind: "aggregate" });

      await expect(app.getTimeseries(timeseriesInput)).rejects.toMatchObject({
        code: "analytics_aggregate_unattended_read",
      });
      expect(repository.tablesRead).toEqual([]);
    });

    it("still reads an aggregate's series under a route's proof", async () => {
      const { app, repository } = await harness(false, { kind: "aggregate" });

      await app.getTimeseries(timeseriesInput, {
        authorization: analyticsProof({ projectId: PROJECT_ID }),
      });

      expect(repository.tablesRead).toEqual(["trace_analytics_rollup"]);
    });
  });
});
