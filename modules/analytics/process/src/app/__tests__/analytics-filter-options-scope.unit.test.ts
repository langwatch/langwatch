import type { FilterField } from "@langwatch/analytics-contract";
import type { Authorization } from "@langwatch/authorization";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedAudience,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { Project, ProjectApi } from "@langwatch/project-contract";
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

const restricting = (
  pattern: string,
  audience: Partial<ResolvedAudience> = { groupIds: ["group-people"] },
): ResolvedDataPrivacy => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  customAttributes: [
    {
      pattern,
      disposition: "restrict",
      audience: { ...EMPTY_AUDIENCE, ...audience },
    },
  ],
});

async function appOver({
  policy = PLATFORM_DEFAULT_DATA_PRIVACY,
  sharedPolicy = policy,
  isPolicyUnreadable = false,
  rows = [],
}: {
  policy?: ResolvedDataPrivacy;
  /** The policy across an aggregate and the projects it reads. */
  sharedPolicy?: ResolvedDataPrivacy;
  isPolicyUnreadable?: boolean;
  rows?: Record<string, unknown>[];
} = {}) {
  const translateLegacyFilters = vi.fn<TraceApi["translateLegacyFilters"]>(() => ({
    conditions: ["ts.ContainsErrorStatus = true"],
    params: { f0_values: ["otlp2"] },
    hasUnsupportedFilters: false,
  }));
  const policyReads: string[] = [];
  const statements: { sql: string; params: Record<string, unknown> | undefined }[] = [];
  const clickhouse = createApiFixture<ClickHouseQueryClient>({
    query: async (request) => {
      statements.push({ sql: request.sql, params: request.params });
      return { rows: rows as never[] };
    },
  });
  const app = await AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      authz: authzGranting({
        grants: () => true,
        overrides: {
          authorizeInternal: async ({ projectId }) => analyticsProof({ projectId }),
        },
      }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: async ({ projectId }) => {
          policyReads.push(projectId);
          if (isPolicyUnreadable) throw new Error("the policy store is away");
          return policy;
        },
        getResolvedForProjects: async () => sharedPolicy,
      }),
      projects: createApiFixture<ProjectApi>({
        findById: async (id) => ({ id, kind: "application" }) as Project,
      }),
      plans: createApiFixture<EntitlementApi>(),
      traces: createApiFixture<TraceApi>({
        translateLegacyFilters,
        findProjectsHoldingRemovedTraces: async () => [],
      }),
      retention: createApiFixture<DataRetentionApi>({ getPlatformDefaultRetentionDays: () => 30 }),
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
  return { app, translateLegacyFilters, statements, policyReads };
}

describe("AnalyticsModule.filterOptions", () => {
  describe("given a metadata key restricted to a group the member is not in", () => {
    const MEMBER = analyticsProof({ projectId: "project-1", userId: "user-1" });
    const picker = async ({
      pattern = "acme.salary_band",
      authorization = MEMBER,
      rows,
    }: {
      pattern?: string;
      authorization?: Authorization;
      rows?: Record<string, unknown>[];
    } = {}) => {
      const { app, statements } = await appOver({ policy: restricting(pattern), rows });
      const ask = (field: FilterField, key?: string, subkey?: string) =>
        app.filterOptions(
          { projectId: "project-1", field, key, subkey, startDate: 1, endDate: 2 },
          { authorization },
        );
      return { ask, statements };
    };

    /** @scenario "The metadata value picker is empty for a restricted key" */
    it("offers a member none of its values, and reads another key's as before", async () => {
      const { ask, statements } = await picker();

      expect(await ask("metadata.value", "acme·salary_band")).toEqual([]);
      expect(statements).toEqual([]);

      await ask("metadata.value", "channel");
      expect(statements).toHaveLength(1);
    });

    /** @scenario "The metadata value picker is empty for a restricted key" */
    it("offers no range of a restricted event metric whose name holds a dot", async () => {
      const { ask, statements } = await picker({ pattern: "event.metrics.pay.amount" });

      expect(await ask("events.metrics.value", "feedback", "pay·amount")).toEqual([]);
      expect(statements).toEqual([]);

      await ask("events.metrics.value", "feedback", "score");
      expect(statements).toHaveLength(1);
    });

    /** @scenario "A read the platform makes for itself is offered no restricted value" */
    it("offers a platform read none of its values either", async () => {
      const { ask, statements } = await picker({
        authorization: analyticsProof({ projectId: "project-1" }),
      });

      expect(await ask("metadata.value", "acme·salary_band")).toEqual([]);
      expect(statements).toEqual([]);
    });

    /** @scenario "The user, thread, customer and label pickers are empty when their attribute is restricted" */
    it.each([
      ["metadata.user_id", "langwatch.user.id"],
      ["metadata.thread_id", "metadata.thread_id"],
      ["metadata.customer_id", "langwatch.customer_id"],
      ["metadata.labels", "langwatch.labels"],
    ] as const)("offers nothing for %s under a rule on %s", async (field, pattern) => {
      const restricted = await picker({ pattern });
      const other = await picker();

      expect(await restricted.ask(field)).toEqual([]);
      expect(restricted.statements).toEqual([]);

      await other.ask(field);
      expect(other.statements).toHaveLength(1);
    });

    /** @scenario "The metadata pickers leave out restricted keys" */
    it("leaves out restricted names, and the JSON values that hold one", async () => {
      const option = (field: string) => ({ field, label: field, count: 1 });
      const names = await picker({ rows: [option("acme·salary_band"), option("channel")] });
      const values = await picker({
        pattern: "profile.age",
        rows: [option('{"age":42}'), option('{"message":"hi"}')],
      });
      const fields = (options: { field: string }[]) => options.map(({ field }) => field);

      expect(fields(await names.ask("metadata.key"))).toEqual(["channel"]);
      expect(fields(await values.ask("metadata.value", "profile"))).toEqual(['{"message":"hi"}']);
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

describe("AnalyticsModule.getTimeseries", () => {
  describe("given a user attribute restricted to a group, or to one API key", () => {
    const byUser = {
      projectId: "project-1",
      startDate: 1,
      endDate: 2,
      filters: {},
      series: [{ metric: "metadata.trace_id", aggregation: "cardinality" as const }],
      groupBy: "metadata.user_id",
      timeZone: "UTC",
    };
    const REFUSED = { code: "analytics_attribute_restricted" };
    const keyProof = (apiKeyId: string) => analyticsProof({ projectId: "project-1", apiKeyId });

    /** @scenario "A chart grouped by a restricted attribute is refused" */
    it("refuses the member a chart grouped by it, and answers the count", async () => {
      const { app } = await appOver({ policy: restricting("langwatch.user_id") });
      const authorization = analyticsProof({ projectId: "project-1", userId: "user-1" });

      await expect(app.getTimeseries(byUser, { authorization })).rejects.toMatchObject(REFUSED);
      await expect(
        app.getTimeseries({ ...byUser, groupBy: undefined }, { authorization }),
      ).resolves.toEqual({ previousPeriod: [], currentPeriod: [] });
    });

    /** @scenario "A chart that leaves out an origin is refused when the origin is restricted" */
    it("refuses the member a count that leaves out an origin, and answers one without Langy", async () => {
      const { app } = await appOver({ policy: restricting("langwatch.origin") });
      const authorization = analyticsProof({ projectId: "project-1", userId: "user-1" });
      const count = { ...byUser, groupBy: undefined };

      await expect(
        app.getTimeseries({ ...count, excludeOrigins: ["simulation"] }, { authorization }),
      ).rejects.toMatchObject({ ...REFUSED, meta: { fields: ["excludeOrigins"] } });
      await expect(
        app.getTimeseries({ ...count, excludeOrigins: ["langy"] }, { authorization }),
      ).resolves.toBeDefined();
      await expect(app.getTimeseries(count, { authorization })).resolves.toBeDefined();
    });

    /** @scenario "The privacy rules are read once for a chart, and only when it needs them" */
    it("reads the rules once, and not for a chart that reads no attribute", async () => {
      const { app, policyReads } = await appOver({ policy: restricting("acme.*") });
      const authorization = analyticsProof({ projectId: "project-1", userId: "user-1" });

      await app.getTimeseries(byUser, { authorization });
      expect(policyReads).toEqual(["project-1"]);
      const plain = { ...byUser, groupBy: undefined, excludeOrigins: ["langy"] };
      await app.getTimeseries(plain, { authorization });
      expect(policyReads).toHaveLength(1);
    });

    /** @scenario "A chart read with an API key follows the rule's audience" */
    it("answers the key the rule names, and refuses another", async () => {
      const { app } = await appOver({
        policy: restricting("langwatch.user_id", { admins: true, apiKeyIds: ["key-named"] }),
      });

      await expect(
        app.getTimeseries(byUser, { authorization: keyProof("key-other") }),
      ).rejects.toMatchObject(REFUSED);
      await expect(
        app.getTimeseries(byUser, { authorization: keyProof("key-named") }),
      ).resolves.toBeDefined();
    });

    /** @scenario "A chart of an aggregate project follows the rules of every project it reads" */
    it("refuses a key a chart grouped by what a project of the aggregate restricts", async () => {
      const { app } = await appOver({ sharedPolicy: restricting("langwatch.user_id") });
      const aggregate = analyticsProof({
        projectId: "project-1",
        apiKeyId: "key-1",
        shared: [{ projectId: "project-2", from: 0 }],
      });

      await expect(app.getTimeseries(byUser, { authorization: aggregate })).rejects.toMatchObject(
        REFUSED,
      );
      await expect(
        app.getTimeseries(byUser, { authorization: keyProof("key-1") }),
      ).resolves.toBeDefined();
    });

    /** @scenario "A chart of an aggregate project follows the rules of every project it reads" */
    it("refuses a member feedback filtered by it, read under a cost proof", async () => {
      const { app } = await appOver({ sharedPolicy: restricting("langwatch.user_id") });
      const feedbacksWith = (shared: { projectId: string; from: number }[]) =>
        app.getFeedbacks(
          {
            projectId: "project-1",
            startDate: 1,
            endDate: 2,
            filters: { "metadata.user_id": ["u-1"] },
          },
          {
            authorization: analyticsProof({
              projectId: "project-1",
              userId: "user-1",
              permission: "cost:view",
              shared,
            }),
          },
        );

      await expect(feedbacksWith([{ projectId: "project-2", from: 0 }])).rejects.toMatchObject(
        REFUSED,
      );
      await expect(feedbacksWith([])).resolves.toBeDefined();
    });

    /** @scenario "The documents an app used are refused when a rule hides them" */
    it("refuses the top documents under a rule on the retrieved documents", async () => {
      const input = { projectId: "project-1", startDate: 1, endDate: 2, filters: {} };
      const authorization = analyticsProof({ projectId: "project-1", userId: "user-1" });
      const under = async (pattern: string) =>
        (await appOver({ policy: restricting(pattern) })).app.getTopUsedDocuments(input, {
          authorization,
        });

      await expect(under("langwatch.rag.contexts")).rejects.toMatchObject({
        ...REFUSED,
        meta: { fields: ["documents"] },
      });
      await expect(under("acme.*")).resolves.toBeDefined();
    });

    /** @scenario "A chart refused while the policy cannot be read may be read again" */
    it("refuses attribute charts and documents for now while the policy cannot be read", async () => {
      const { app } = await appOver({ isPolicyUnreadable: true });
      const member = analyticsProof({ projectId: "project-1", userId: "user-1" });
      const input = { projectId: "project-1", startDate: 1, endDate: 2, filters: {} };
      const filters = { "metadata.user_id": ["u-1"] };
      const FOR_NOW = { code: "data_privacy_rules_unavailable", httpStatus: 503, retryable: true };

      for (const authorization of [member, keyProof("key-1")]) {
        await expect(app.getTimeseries(byUser, { authorization })).rejects.toMatchObject(FOR_NOW);
        await expect(app.getTopUsedDocuments(input, { authorization })).rejects.toMatchObject(
          FOR_NOW,
        );
      }
      await expect(
        app.getFeedbacks({ ...input, filters }, { authorization: member }),
      ).rejects.toMatchObject(FOR_NOW);
      await expect(
        app.getTimeseries({ ...byUser, groupBy: undefined }, { authorization: member }),
      ).resolves.toBeDefined();
    });

    /** @scenario "A scheduled read is refused only when its groups are shown to people" */
    it("answers a read for no one, unless its groups are shown to people", async () => {
      const { app } = await appOver({ policy: restricting("langwatch.user_id") });

      await expect(app.getTimeseries(byUser)).resolves.toBeDefined();
      await expect(app.getTimeseries(byUser, { isShownToPeople: true })).rejects.toMatchObject(
        REFUSED,
      );
    });

    /** @scenario "A chart filtered by a restricted attribute is refused" */
    it("refuses documents, feedback and a picker filtered by it", async () => {
      const { app } = await appOver({ policy: restricting("langwatch.user_id") });
      const authorization = analyticsProof({ projectId: "project-1", userId: "user-1" });
      const filters = { "metadata.user_id": ["u-1"] };
      const input = { projectId: "project-1", startDate: 1, endDate: 2, filters };

      await expect(app.getTopUsedDocuments(input, { authorization })).rejects.toMatchObject(
        REFUSED,
      );
      await expect(app.getFeedbacks(input, { authorization })).rejects.toMatchObject(REFUSED);
      await expect(
        app.filterOptions({ ...input, field: "traces.origin" }, { authorization }),
      ).rejects.toMatchObject(REFUSED);
    });
  });
});
