/**
 * @vitest-environment node
 * What a write stores of the online evaluation query fields.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MonitorQueryService } from "../monitor-query.service.ts";

const queries = MonitorQueryService.create({
  analytics: createApiFixture<AnalyticsApi>(),
  featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
  projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
});

describe("the query columns a write stores", () => {
  describe("when the stored end rule reads as unset and the write leaves it out", () => {
    /** @scenario "A write keeps a stored setting it leaves out, even one this release cannot read" */
    it("names only the fields the write sent", async () => {
      const columns = await queries.columnsFor({
        projectId: "project-1",
        write: { dailyCapUsd: 2 },
        existing: { level: "thread", query: null, endRule: null, schedule: null, dailyCapUsd: 1 },
      });

      expect(columns).toEqual({ dailyCapUsd: 2, matchPlan: null });
      expect(columns).not.toHaveProperty("endRule");
    });
  });
});
