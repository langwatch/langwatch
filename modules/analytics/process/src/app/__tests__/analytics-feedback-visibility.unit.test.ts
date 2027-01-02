/**
 * @vitest-environment node
 * The feedback list and its pages follow the data-privacy rules of whoever reads them.
 * Spec: modules/analytics/specs/analytics-timeseries.feature
 */
import type { Authorization } from "@langwatch/authorization";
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
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { analyticsProof } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import { ClickHouseAnalyticsRepository } from "../../repositories/clickhouse/clickhouse.analytics.repository.ts";
import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { authzGranting } from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";

const INPUT = { projectId: "project-1", startDate: 1, endDate: 2 };
const MEMBER = analyticsProof({
  projectId: "project-1",
  userId: "user-1",
  permission: "cost:view",
});
const PLATFORM = analyticsProof({ projectId: "project-1", permission: "cost:view" });

/** One feedback as the store holds it: every attribute under its full name. */
const STORED = {
  trace_id: "trace-1",
  event_id: "span-1",
  event_index: 1,
  started_at: 1_000,
  event_type: "thumbs_up_down",
  attributes: {
    "event.type": "thumbs_up_down",
    "event.metrics.vote": "-1",
    "event.details.feedback": "arrived late",
    "event.details.channel": "chat",
  },
};

const PEOPLE = {
  disposition: "restrict" as const,
  audience: { ...EMPTY_AUDIENCE, groupIds: ["group-people"] },
};

const restricting = (patterns: readonly string[]): ResolvedDataPrivacy => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  customAttributes: patterns.map((pattern) => ({ pattern, ...PEOPLE })),
});

/** The policy of `project-1` read with its member `project-2`, which alone holds the rule. */
const AGGREGATE = analyticsProof({
  projectId: "project-1",
  userId: "user-1",
  permission: "cost:view",
  shared: [{ projectId: "project-2", from: 0 }],
});

const restrictingContent = (category: "input" | "tools"): ResolvedDataPrivacy => ({
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories, [category]: PEOPLE },
});

async function appUnder(policy: ResolvedDataPrivacy, memberPolicy = policy, row: object = STORED) {
  const clickhouse = createApiFixture<ClickHouseQueryClient>({
    query: async () => ({ rows: [row] as never[] }),
  });
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>(),
      authz: authzGranting({ grants: () => true }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({
        getResolvedForProject: async () => policy,
        getResolvedForProjects: async ({ projectIds }) =>
          projectIds.includes("project-2") ? memberPolicy : policy,
      }),
      projects: createApiFixture<ProjectApi>(),
      plans: createApiFixture<EntitlementApi>(),
      traces: createApiFixture<TraceApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: {
      ...MemoryAnalyticsRepositories.create(),
      analytics: ClickHouseAnalyticsRepository.create({ clickhouse }),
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
}

/** The one stored feedback as the read answers it under a policy. */
type Listed = (
  policy: ResolvedDataPrivacy,
  authorization?: Authorization,
  memberPolicy?: ResolvedDataPrivacy,
) => Promise<unknown>;

const listed: Listed = async (policy, authorization = MEMBER, memberPolicy = policy) => {
  const app = await appUnder(policy, memberPolicy);
  return (await app.getFeedbacks(INPUT, { authorization })).events[0];
};

const paged: Listed = async (policy, authorization = MEMBER, memberPolicy = policy) => {
  const app = await appUnder(policy, memberPolicy);
  return (await app.getFeedbacksPage(INPUT, { authorization })).events[0];
};

const VOTE = { key: "vote", value: -1 };
const TYPE = { key: "event.type", value: "thumbs_up_down" };
const COMMENT = { key: "event.details.feedback", value: "arrived late" };
const CHANNEL = { key: "event.details.channel", value: "chat" };

describe.each([
  ["the feedback list", listed],
  ["a page of the feedback list", paged],
])("given %s", (_, read) => {
  /** @scenario "Feedback events follow the reader's attribute rules" */
  it("lists every detail and score when no rule names one", async () => {
    expect(await read(restricting([]))).toMatchObject({
      event_type: "thumbs_up_down",
      metrics: [VOTE],
      event_details: [TYPE, COMMENT, CHANNEL],
    });
  });

  /** @scenario "Feedback events follow the reader's attribute rules" */
  it.each([
    ["one detail", "event.details.feedback", { metrics: [VOTE], event_details: [TYPE, CHANNEL] }],
    ["every detail", "event.details", { metrics: [VOTE], event_details: [TYPE] }],
    ["a pattern of details", "event.details.*", { metrics: [VOTE], event_details: [TYPE] }],
    [
      "a score, which is listed without its prefix",
      "event.metrics.vote",
      { metrics: [], event_details: [TYPE, COMMENT, CHANNEL] },
    ],
    [
      "the event type",
      "event.type",
      { event_type: "[REDACTED]", metrics: [VOTE], event_details: [COMMENT, CHANNEL] },
    ],
  ])("applies a rule on %s", async (_name, pattern, expected) => {
    expect(await read(restricting([pattern]))).toMatchObject(expected);
  });

  /** @scenario "Feedback events follow the reader's attribute rules" */
  it("applies the rule to a read for no one member", async () => {
    expect(await read(restricting(["event.details.feedback"]), PLATFORM)).toMatchObject({
      event_details: [TYPE, CHANNEL],
    });
  });

  /** @scenario "An aggregate's feedback follows the rules of its member projects" */
  it("applies a member project's rule when the aggregate has none", async () => {
    const memberRule = restricting(["event.details.feedback"]);

    expect(await read(restricting([]), AGGREGATE, memberRule)).toMatchObject({
      event_details: [TYPE, CHANNEL],
    });
  });

  /** @scenario "Feedback follows the reader's content rules" */
  it.each(["input", "tools"] as const)(
    "keeps the vote and hides the details when captured %s is restricted",
    async (category) => {
      const hidden = [TYPE, COMMENT, CHANNEL].map(({ key }) => ({ key, value: "[REDACTED]" }));

      expect(await read(restrictingContent(category))).toMatchObject({
        event_type: "thumbs_up_down",
        metrics: [VOTE],
        event_details: hidden,
      });
    },
  );
});

const DOCUMENT = { documentId: "doc-1", count: "3", trace_id: "trace-1", content: "opening hours" };

/** The one used document as the read answers it under a policy. */
const topDocument = async (
  policy: ResolvedDataPrivacy,
  authorization = MEMBER,
  memberPolicy = policy,
) => {
  const app = await appUnder(policy, memberPolicy, { ...DOCUMENT, total: "7" });
  return app.getTopUsedDocuments(INPUT, { authorization });
};

describe("given the most used documents", () => {
  const shown = { documentId: "doc-1", count: 3, traceId: "trace-1", content: "opening hours" };
  const withoutText = { ...shown, content: "[REDACTED]" };
  const hidden = { ...withoutText, documentId: "[REDACTED]" };
  const only = (document: object) => ({ topDocuments: [document], totalUniqueDocuments: 7 });

  /** @scenario "The most used documents follow the reader's data-privacy rules" */
  it("lists the document as stored when no rule names it", async () => {
    expect(await topDocument(restricting(["acme.*"]))).toEqual(only(shown));
  });

  /** @scenario "The most used documents follow the reader's data-privacy rules" */
  it.each([
    ["captured input", restrictingContent("input"), withoutText],
    ["tool calls", restrictingContent("tools"), hidden],
    ["the attribute that holds them", restricting(["langwatch.rag.*"]), hidden],
  ])("keeps the usage count when %s is restricted", async (_name, policy, expected) => {
    expect(await topDocument(policy)).toEqual(only(expected));
  });

  /** @scenario "The most used documents follow the reader's data-privacy rules" */
  it("applies a member project's rule when the aggregate has none", async () => {
    expect(await topDocument(restricting([]), AGGREGATE, restrictingContent("tools"))).toEqual(
      only(hidden),
    );
  });
});
