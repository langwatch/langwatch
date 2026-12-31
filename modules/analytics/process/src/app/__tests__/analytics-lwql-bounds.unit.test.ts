/**
 * `AnalyticsModule.executeLangWatchQL` — every execution is counted against the
 * project's tier-effective window before it runs; an over-limit caller never
 * reaches the executor.
 * @vitest-environment node
 */
import {
  LWQL_AGENT_JUDGE_PER_MINUTE,
  LWQL_ALERT_SWEEP_PER_MINUTE,
  LWQL_BACKFILL_PER_MINUTE,
  LWQL_BACKFILL_PREVIEW_PER_MINUTE,
  LWQL_INSIGHT_BOARD_CHECK_PER_MINUTE,
  type LangWatchQLRateBudget,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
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
import { EVERY_CATALOGUE_PERMISSION } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";

const TIER_PLAN_TYPE: Record<string, string> = {
  "org-free": "FREE",
  "org-enterprise": "ENTERPRISE",
};

/**
 * The app as production composes it, minus the substrate: no identity is
 * provisioned, so an ADMITTED execution answers `lwql_unavailable` from the
 * executor door — how a window refusal is told apart from one past it.
 */
async function harness() {
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>(),
      authz: createApiFixture<AuthzApi>(),
      dataPrivacy: createApiFixture<DataPrivacyApi>(),
      projects: createApiFixture<ProjectApi>({
        getOrganizationId: async (projectId) =>
          projectId === "project-enterprise" ? "org-enterprise" : "org-free",
      }),
      plans: createApiFixture<EntitlementApi>({
        requestBound: ({ key, organizationId }) =>
          Promise.resolve(resolveRequestBound(key, TIER_PLAN_TYPE[organizationId] ?? "FREE")),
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

  const execute = (projectId: string, rateBudget?: LangWatchQLRateBudget) =>
    app
      .executeLangWatchQL({
        project: { id: projectId, lwqlKey: "lwql-key" },
        protections: { catalogue: EVERY_CATALOGUE_PERMISSION },
        sql: "SELECT 1",
        ...(rateBudget === undefined ? {} : { rateBudget }),
      })
      .then(
        () => "executed",
        (error: unknown) =>
          error instanceof Error && "code" in error ? String(error.code) : "unknown",
      );

  return { execute };
}

const FREE_QUERIES_PER_MINUTE = resolveRequestBound("lwqlPerMinute", "FREE");

describe("AnalyticsModule.executeLangWatchQL", () => {
  describe("given a free-tier project under its query ceiling", () => {
    it("reaches the executor for every query", async () => {
      const { execute } = await harness();

      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        expect(await execute("project-free")).toBe("lwql_unavailable");
      }
    });
  });

  describe("given a free-tier project at its query ceiling", () => {
    it("refuses the next query 429 and never reaches the executor", async () => {
      const { execute } = await harness();
      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        await execute("project-free");
      }

      expect(await execute("project-free")).toBe("lwql_rate_limited");
    });
  });

  describe("given an enterprise project past the free query ceiling", () => {
    it("still reaches the executor: the ceiling is tier-resolved, not static", async () => {
      const { execute } = await harness();
      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        await execute("project-enterprise");
      }

      expect(await execute("project-enterprise")).toBe("lwql_unavailable");
    });
  });

  describe("given the value alert sweep's own budget", () => {
    it("still runs an alert statement once the members' window is spent", async () => {
      const { execute } = await harness();
      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        await execute("project-free");
      }

      expect(await execute("project-free", "alert_sweep")).toBe("lwql_unavailable");
    });

    it("refuses an alert statement past its own bound and leaves members' runs alone", async () => {
      const { execute } = await harness();
      for (let index = 0; index < LWQL_ALERT_SWEEP_PER_MINUTE; index++) {
        expect(await execute("project-free", "alert_sweep")).toBe("lwql_unavailable");
      }

      expect(await execute("project-free", "alert_sweep")).toBe("lwql_rate_limited");
      expect(await execute("project-free")).toBe("lwql_unavailable");
    });
  });

  describe("given an evaluation backfill's own budget", () => {
    /** @scenario "A backfill's queries never take a live evaluation's" */
    it("refuses the backfill past its bound and leaves the project's own window alone", async () => {
      const { execute } = await harness();
      for (let index = 0; index < LWQL_BACKFILL_PER_MINUTE; index++) {
        expect(await execute("project-free", "backfill")).toBe("lwql_unavailable");
      }

      expect(await execute("project-free", "backfill")).toBe("lwql_rate_limited");
      expect(await execute("project-free")).toBe("lwql_unavailable");
    });
  });

  describe("given the previews of backfills' own budget", () => {
    /** @scenario "A preview draws on its own limit and says so in its own words" */
    it("still runs a preview while a backfill has used up its window, up to its own bound", async () => {
      const { execute } = await harness();
      for (let index = 0; index <= LWQL_BACKFILL_PER_MINUTE; index++) {
        await execute("project-free", "backfill");
      }

      for (let index = 0; index < LWQL_BACKFILL_PREVIEW_PER_MINUTE; index++) {
        expect(await execute("project-free", "backfill_preview")).toBe("lwql_unavailable");
      }
      expect(await execute("project-free", "backfill_preview")).toBe("lwql_rate_limited");
    });
  });
});

describe("AnalyticsModule.executeLangWatchQL on budgets beside the backfill's", () => {
  describe("given the agent judges' own budget", () => {
    it("leaves the members' whole window once its own is spent", async () => {
      const { execute } = await harness();
      for (let index = 0; index < LWQL_AGENT_JUDGE_PER_MINUTE; index++) {
        expect(await execute("project-free", "agent_judge")).toBe("lwql_unavailable");
      }
      expect(await execute("project-free", "agent_judge")).toBe("lwql_rate_limited");

      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        expect(await execute("project-free")).toBe("lwql_unavailable");
      }
    });
  });

  describe("given the insights board check's own budget", () => {
    /** @scenario "The check takes nothing from the limit Langy and members share" */
    it("leaves the members' and the sweep's whole windows once its own is spent", async () => {
      const { execute } = await harness();
      for (let index = 0; index < LWQL_INSIGHT_BOARD_CHECK_PER_MINUTE; index++) {
        expect(await execute("project-free", "insight_board_check")).toBe("lwql_unavailable");
      }
      expect(await execute("project-free", "insight_board_check")).toBe("lwql_rate_limited");

      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        expect(await execute("project-free")).toBe("lwql_unavailable");
      }
      for (let index = 0; index < LWQL_ALERT_SWEEP_PER_MINUTE; index++) {
        expect(await execute("project-free", "alert_sweep")).toBe("lwql_unavailable");
      }
    });

    /** @scenario "The check takes nothing from the limit Langy and members share" */
    it("still runs once the members' and the sweep's windows are spent", async () => {
      const { execute } = await harness();
      for (let index = 0; index < FREE_QUERIES_PER_MINUTE; index++) {
        await execute("project-free");
      }
      for (let index = 0; index < LWQL_ALERT_SWEEP_PER_MINUTE; index++) {
        await execute("project-free", "alert_sweep");
      }

      expect(await execute("project-free", "insight_board_check")).toBe("lwql_unavailable");
    });
  });
});
