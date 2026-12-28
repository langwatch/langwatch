import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { ProjectApi } from "@langwatch/project-contract";
/**
 * @vitest-environment node
 * A filter picker's other selections narrow its options through Trace's grammar.
 * Spec: modules/trace/specs/trace-legacy-filtered-search.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { analyticsProof } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import { FilterOptionsClickHouseRepository } from "../../repositories/clickhouse/clickhouse.filter-options.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { authzGranting } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";

async function appOver({ policy }: { policy?: ResolvedDataPrivacy } = {}) {
  const translateLegacyFilters = vi.fn<TraceApi["translateLegacyFilters"]>(() => ({
    conditions: ["ts.ContainsErrorStatus = true"],
    params: { f0_values: ["otlp2"] },
    hasUnsupportedFilters: false,
  }));
  const statements: { sql: string; params: Record<string, unknown> | undefined }[] = [];
  const clickhouse = createApiFixture<ClickHouseQueryClient>({
    query: async (request) => {
      statements.push({ sql: request.sql, params: request.params });
      return { rows: [] };
    },
  });
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>(),
      authz: authzGranting({ grants: () => true }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>(
        policy
          ? {
              getResolvedForProject: async () => policy,
              getResolvedForProjects: async () => policy,
            }
          : {},
      ),
      projects: createApiFixture<ProjectApi>(),
      plans: createApiFixture<EntitlementApi>(),
      traces: createApiFixture<TraceApi>({ translateLegacyFilters }),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: {
      ...MemoryAnalyticsRepositories.create(),
      filterOptions: FilterOptionsClickHouseRepository.create({ clickhouse }),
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
    secrets: analyticsTestSecrets(),
  });
  return { app, translateLegacyFilters, statements };
}

describe("AnalyticsModule.filterOptions", () => {
  describe("given a metadata key restricted to a group the member is not in", () => {
    /** @scenario "The metadata value picker is empty for a restricted key" */
    it("offers none of its values, and reads another key's as before", async () => {
      const { app, statements } = await appOver({
        policy: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY,
          customAttributes: [
            {
              pattern: "acme.salary_band",
              disposition: "restrict",
              audience: { ...EMPTY_AUDIENCE, groupIds: ["group-people"] },
            },
          ],
        },
      });
      const valuesOf = (key: string) =>
        app.filterOptions(
          { projectId: "project-1", field: "metadata.value", key, startDate: 1, endDate: 2 },
          { authorization: analyticsProof({ projectId: "project-1" }) },
        );

      expect(await valuesOf("acme·salary_band")).toEqual([]);
      expect(statements).toEqual([]);

      await valuesOf("channel");
      expect(statements).toHaveLength(1);
    });
  });

  describe("given a picker for one field with other filters selected", () => {
    /** @scenario "Analytics' filter picker is scoped through Trace's translation" */
    it("asks Trace to translate the other filters, leaving out the field being picked", async () => {
      const { app, translateLegacyFilters } = await appOver();

      await app.filterOptions(
        {
          projectId: "project-1",
          field: "metadata.user_id",
          startDate: 1,
          endDate: 2,
          filters: { "metadata.user_id": ["u-1"], "traces.error": ["true"] },
        },
        { authorization: analyticsProof({ projectId: "project-1" }) },
      );

      expect(translateLegacyFilters).toHaveBeenCalledWith({
        filters: { "traces.error": ["true"] },
        fenced: true,
      });
    });

    /** @scenario "Analytics' filter picker is scoped through Trace's translation" */
    it("scopes the options query by Trace's conditions and their bound parameters", async () => {
      const { app, statements } = await appOver();

      await app.filterOptions(
        {
          projectId: "project-1",
          field: "metadata.user_id",
          startDate: 1,
          endDate: 2,
          filters: { "traces.error": ["true"] },
        },
        { authorization: analyticsProof({ projectId: "project-1" }) },
      );

      expect(statements.at(0)?.sql).toContain("ts.ContainsErrorStatus = true");
      expect(statements.at(0)?.params).toMatchObject({ scope_f0_values: ["otlp2"] });
    });
  });
});
