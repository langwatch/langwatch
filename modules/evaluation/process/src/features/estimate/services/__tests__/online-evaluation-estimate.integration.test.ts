/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 * The estimate's statements on ClickHouse against a scratch `traces` table with the view's
 * columns, each read inside the wrapper its pass names.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type {
  AnalyticsApi,
  LangWatchQLPassInput,
  LangWatchQLProtections,
  LangWatchQLQueryResult,
} from "@langwatch/analytics-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryOnlineEvaluationEstimateCacheRepository } from "../../../../repositories/memory/memory.online-evaluation-estimate-cache.repository.ts";
import { EvaluationJudgeRouteService } from "../../../../services/evaluation-judge-route.service.ts";
import { EvaluationJudgeRoutingService } from "../../../../services/evaluation-judge-routing.service.ts";
import { OnlineEvaluationReaderService } from "../../../../services/online-evaluation-reader.service.ts";
import { EvaluationEditorFlagService } from "../../../execution/services/evaluation-editor-flag.service.ts";
import { OnlineEvaluationEstimateService } from "../online-evaluation-estimate.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const DATABASE = `online_estimate_${generate("test").toString().toLowerCase()}`;
const NOW = Temporal.Instant.from("2026-12-13T10:00:00Z");
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** The wrapper each pass the estimate asks for runs inside, as the pass contract describes it. */
function passSql({ sql, pass }: LangWatchQLPassInput): {
  query: string;
  params: Record<string, unknown>;
} {
  switch (pass.kind) {
    case "count":
      return {
        query: `SELECT count() AS total FROM (SELECT q.TraceId FROM (${sql}) AS q LIMIT ${pass.limit})`,
        params: {},
      };
    case "keys":
      return {
        query: `SELECT q.TraceId AS TraceId FROM (${sql}) AS q ORDER BY TraceId LIMIT ${pass.limit}`,
        params: {},
      };
    case "page":
      return {
        query: `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN {trace_ids:Array(String)}`,
        params: { trace_ids: [...pass.traceIds] },
      };
    default:
      throw new Error(`The estimate asks for no ${pass.kind} pass`);
  }
}

/** Analytics answering the estimate's passes from ClickHouse, the rate limit admitting all. */
function analyticsOver(client: ClickHouseClient) {
  return createApiFixture<AnalyticsApi>({
    resolveRunCaller: async ({ projectId }) => ({
      project: { id: projectId, lwqlKey: "estimate-test-key" },
      protections: PROTECTIONS,
    }),
    assertLangWatchQLWithinBounds: async () => undefined,
    executeLangWatchQLPass: async (input): Promise<LangWatchQLQueryResult> => {
      const { query, params } = passSql(input);
      const result = await client.query({
        query,
        format: "JSON",
        query_params: { ...input.parameters, ...params },
      });
      const body = (await result.json()) as {
        meta: { name: string; type: string }[];
        data: Record<string, unknown>[];
      };
      return {
        columns: body.meta,
        rows: body.data,
        statistics: { elapsedMs: 0, rowsRead: 0, bytesRead: 0, rowsReturned: body.data.length },
        diagnostics: [],
        followsTimeWindow: false,
        followsGranularity: false,
      };
    },
  });
}

function at(hoursAgo: number): string {
  return NOW.subtract({ hours: hoursAgo })
    .toString({ fractionalSecondDigits: 3 })
    .replace("T", " ")
    .replace("Z", "");
}

function planOf(conditions: string[]): MonitorMatchPlan {
  return {
    version: 2,
    mode: "streaming",
    conditions: conditions.map((text) => ({
      text,
      kind: "attribute",
      reads: [],
      runsOn: "arriving_trace",
      dependsOn: null,
      filter: null,
    })),
    end: null,
    reads: [],
    dependsOn: [],
    variables: [],
  };
}

describe.skipIf(!clickHouseUrl)("the online evaluation estimate over ClickHouse", () => {
  let client: ClickHouseClient;
  let inDatabase: ClickHouseClient;

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces (TenantId String, TraceId String, ` +
        `OccurredAt DateTime64(3), Attributes Map(String, String), ` +
        `CapturedInput String, CapturedOutput String) ENGINE = MergeTree ORDER BY TraceId`,
    });
    const support = { team: "support", "gen_ai.conversation.id": "c1" };
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: [
        // Two matches inside the 7-day window, one in the same conversation as the first.
        { TraceId: "t1", OccurredAt: at(2), Attributes: support, CapturedInput: "a".repeat(300) },
        { TraceId: "t2", OccurredAt: at(30), Attributes: support, CapturedInput: "b".repeat(100) },
        // A match before the window, and traffic that does not match.
        { TraceId: "t3", OccurredAt: at(24 * 8), Attributes: support, CapturedInput: "c" },
        { TraceId: "t4", OccurredAt: at(1), Attributes: { team: "sales" }, CapturedInput: "d" },
        // A turn of the matched conversation that does not match itself, before the last day.
        {
          TraceId: "t5",
          OccurredAt: at(40),
          Attributes: { team: "sales", "gen_ai.conversation.id": "c1" },
          CapturedInput: "e",
        },
      ].map((row) => ({ TenantId: "project_1", CapturedOutput: "", ...row })),
    });
    // The conversations view's columns the estimate reads, grouped over the same traces.
    await client.command({
      query:
        `CREATE VIEW ${DATABASE}.conversations AS SELECT ` +
        `Attributes['gen_ai.conversation.id'] AS ConversationId, ` +
        `argMax(TraceId, OccurredAt) AS TraceId, count() AS TraceCount, ` +
        `max(OccurredAt) AS LastTraceAt FROM ${DATABASE}.traces ` +
        `WHERE Attributes['gen_ai.conversation.id'] != '' GROUP BY ConversationId`,
    });
    // The statements name `traces` unqualified, as LangWatchQL's database resolves it.
    inDatabase = createClient({ url: clickHouseUrl, database: DATABASE });
  });

  afterAll(async () => {
    await inDatabase?.close();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  function serviceOver(plan: MonitorMatchPlan) {
    const monitors = createApiFixture<MonitorApi>({
      describeQuery: async () => ({ valid: true, matchPlan: plan }),
    });
    const judgeRouting = EvaluationJudgeRoutingService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    });
    return OnlineEvaluationEstimateService.create({
      analytics: analyticsOver(inDatabase),
      readers: OnlineEvaluationReaderService.create({
        analytics: analyticsOver(inDatabase),
        traces: createApiFixture<TraceApi>({}),
      }),
      monitors,
      modelProviders: createApiFixture<ModelProviderApi>({
        estimateCost: ({ promptTokens }) => (promptTokens ?? 0) * 1e-6,
        listCosts: async () => [],
        isManagedProvider: () => false,
      }),
      routes: EvaluationJudgeRouteService.create({
        judges: createApiFixture<InstantEvalJudgeApi>(),
        judgeRouting,
      }),
      judgeRouting,
      judges: createApiFixture<InstantEvalJudgeApi>(),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
      editorFlag: EvaluationEditorFlagService.create({
        flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization_1",
        }),
      }),
      preconditions: { pickInTime: async () => ({ ids: [], checked: 0 }) },
      cache: MemoryOnlineEvaluationEstimateCacheRepository.create(),
      now: () => NOW,
    });
  }

  /** @scenario "The estimate's statements count and size the right traces on ClickHouse" */
  it("counts only the matching traces inside the window and sizes from their text", async () => {
    const service = serviceOver(planOf(["Attributes['team'] = 'support'"]));

    const estimate = await service.estimate(
      {
        projectId: "project_1",
        level: "trace",
        query: "SELECT * FROM traces WHERE Attributes['team'] = 'support'",
        engine: { kind: "llm_judge", model: "openai/gpt-5" },
      },
      { id: "user_1" },
    );

    if (!estimate.valid) throw new Error(JSON.stringify(estimate.issues));
    expect(estimate.window.days).toBe(7);
    expect(estimate.traces.perDay).toBe(2);
    expect(estimate.matched.perDay).toBeCloseTo(2 / 7);
    expect(estimate.pricing.sizedFrom).toBe("sample");
    expect(estimate.pricing.tokensPerCall).toBe(Math.ceil(200 / 4) + 250);
  });

  /** @scenario "A conversation evaluation counts conversations, not traces" */
  it("counts the two matching traces of one conversation once", async () => {
    const service = serviceOver(planOf(["Attributes['team'] = 'support'"]));

    const estimate = await service.estimate(
      {
        projectId: "project_1",
        level: "conversation",
        query: "SELECT * FROM traces WHERE Attributes['team'] = 'support'",
        engine: { kind: "code" },
      },
      { id: "user_1" },
    );

    if (!estimate.valid) throw new Error(JSON.stringify(estimate.issues));
    expect(estimate.matched.perDay).toBeCloseTo(1 / 7);
  });

  /** @scenario "A batch over conversations counts conversations, not traces" */
  it("counts a batch over conversations on the view's own columns and sizes its turns", async () => {
    const service = serviceOver(planOf(["TraceCount >= 2"]));

    const estimate = await service.estimate(
      {
        projectId: "project_1",
        level: "batch",
        query: "SELECT TraceId, ConversationId FROM conversations WHERE TraceCount >= 2",
        engine: { kind: "llm_judge", model: "openai/gpt-5" },
      },
      { id: "user_1" },
    );

    if (!estimate.valid) throw new Error(JSON.stringify(estimate.issues));
    expect(estimate.matched.perDay * estimate.window.days).toBeCloseTo(1);
    expect(estimate.pricing.sizedFrom).toBe("sample");
  });

  /** @scenario "A conversation call is sized as every turn of the conversation" */
  it("sizes a conversation call as the sampled text times the conversation's turns", async () => {
    const service = serviceOver(planOf(["Attributes['team'] = 'support'"]));

    const estimate = await service.estimate(
      {
        projectId: "project_1",
        level: "conversation",
        query: "SELECT * FROM traces WHERE Attributes['team'] = 'support'",
        engine: { kind: "llm_judge", model: "openai/gpt-5" },
      },
      { id: "user_1" },
    );

    if (!estimate.valid) throw new Error(JSON.stringify(estimate.issues));
    // t1, t2 and t5 are the window's turns of c1: three times the 200-byte sampled average.
    expect(estimate.pricing.tokensPerCall).toBe(Math.ceil((200 * 3) / 4) + 250);
  });
});
