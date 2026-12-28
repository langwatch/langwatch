/**
 * The save check as the app composes it: a save that carries no protections is judged under the
 * project's own, and a statement's projects decide whether the required window applies.
 * @see specs/lwql/query-errors.feature
 * @vitest-environment node
 */
import type { LangWatchQLProtections } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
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
import { describe, expect, it } from "vitest";

import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { LWQL_REQUIRE_TIME_BOUND_FLAG } from "../../services/langwatch-ql-release-flags.service.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";

const ORGANIZATION_ID = "org-saving";
const PROJECT_ID = "project-saving";
const OTHER_PROJECT_ID = "project-other";
const UNBOUNDED_SQL = "SELECT count() AS value FROM traces";

/** Sees no catalogued view: a statement judged under it is refused for its own reason. */
const NOTHING_VISIBLE: LangWatchQLProtections = { catalogue: { permissions: [] } };

/** The app as production composes it, with release_lwql_require_time_bound on for `requiredFor`. */
async function appWith({ requiredFor }: { requiredFor: readonly string[] }) {
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: (key, target) =>
          Promise.resolve(
            key === LWQL_REQUIRE_TIME_BOUND_FLAG &&
              target.kind === "project" &&
              requiredFor.includes(target.projectId),
          ),
      }),
      authz: createApiFixture<AuthzApi>({
        getScope: ({ projectId }) =>
          Promise.resolve({
            type: "project",
            id: projectId ?? PROJECT_ID,
            teamId: `team-${projectId}`,
            organizationId: ORGANIZATION_ID,
          }),
      }),
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: () => Promise.resolve(PLATFORM_DEFAULT_DATA_PRIVACY),
      }),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: () => Promise.resolve(ORGANIZATION_ID),
      }),
      plans: createApiFixture<EntitlementApi>({
        requestBound: ({ key }) => Promise.resolve(resolveRequestBound(key, "ENTERPRISE")),
      }),
      traces: createApiFixture<TraceApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: MemoryAnalyticsRepositories.create(),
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
}

describe("AnalyticsModule.assertLangWatchQLTimeBoundOnSave", () => {
  describe("given release_lwql_require_time_bound is on for the project", () => {
    /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
    it("judges a save that carries no protections under the project's own, which sees traces", async () => {
      const app = await appWith({ requiredFor: [PROJECT_ID] });

      await expect(
        app.assertLangWatchQLTimeBoundOnSave({ projectId: PROJECT_ID, sql: UNBOUNDED_SQL }),
      ).rejects.toMatchObject({
        code: "lwql_not_permitted",
        meta: { violations: [expect.objectContaining({ code: "TIME_RANGE_REQUIRED" })] },
      });
    });

    /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
    it("judges a save under the protections it carries, leaving a hidden view to its run", async () => {
      const app = await appWith({ requiredFor: [PROJECT_ID] });

      await expect(
        app.assertLangWatchQLTimeBoundOnSave({
          projectId: PROJECT_ID,
          sql: UNBOUNDED_SQL,
          protections: NOTHING_VISIBLE,
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe("given a statement that reads two projects", () => {
    /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
    it("refuses it while the flag is on for both", async () => {
      const app = await appWith({ requiredFor: [PROJECT_ID, OTHER_PROJECT_ID] });

      await expect(
        app.assertLangWatchQLTimeBoundOnSave({
          projectId: PROJECT_ID,
          projects: [PROJECT_ID, OTHER_PROJECT_ID],
          sql: UNBOUNDED_SQL,
        }),
      ).rejects.toMatchObject({ code: "lwql_not_permitted" });
    });

    /** @scenario "Saving a statement its run would refuse for want of a time window is refused with the same reason" */
    it("stores it while the flag is on for only one, as its run would read it", async () => {
      const app = await appWith({ requiredFor: [PROJECT_ID] });

      await expect(
        app.assertLangWatchQLTimeBoundOnSave({
          projectId: PROJECT_ID,
          projects: [PROJECT_ID, OTHER_PROJECT_ID],
          sql: UNBOUNDED_SQL,
        }),
      ).resolves.toBeUndefined();
    });
  });
});
