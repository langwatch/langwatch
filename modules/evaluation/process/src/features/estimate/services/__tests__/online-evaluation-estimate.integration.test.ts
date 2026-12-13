/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 * The estimate's statements through the real LangWatchQL policy and pass wrappers, run on
 * ClickHouse against a scratch `traces` table with the view's columns.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { AnalyticsApi, LangWatchQLProtections } from "@langwatch/analytics-contract";
import {
  createLangWatchQLService,
  describeLangWatchQLStatementWith,
  EVERY_CATALOGUE_PERMISSION,
  RecordingLangWatchQLExecutor,
} from "@langwatch/analytics-process/testing";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorApi, MonitorMatchPlan } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryOnlineEvaluationEstimateCacheRepository } from "../../../../repositories/memory/memory.online-evaluation-estimate-cache.repository.ts";
import { OnlineEvaluationEstimateService } from "../online-evaluation-estimate.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const DATABASE = `online_estimate_${generate("test").toString().toLowerCase()}`;
const NOW = Temporal.Instant.from("2026-12-13T10:00:00Z");
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: EVERY_CATALOGUE_PERMISSION,
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** Hands each statement the LangWatchQL service composed to ClickHouse, as the executor does. */
class ClickHouseForwardingExecutor extends RecordingLangWatchQLExecutor {
  constructor(private readonly client: ClickHouseClient) {
    super();
  }

  override async execute(request: Parameters<RecordingLangWatchQLExecutor["execute"]>[0]) {
    this.calls.push(request);
    const result = await this.client.query({
      query: request.sql,
      format: "JSON",
      ...(request.parameters ? { query_params: { ...request.parameters } } : {}),
    });
    const body = (await result.json()) as {
      meta: { name: string; type: string }[];
      data: Record<string, unknown>[];
      statistics?: { elapsed: number; rows_read: number; bytes_read: number };
    };
    return {
      columns: body.meta,
      rows: body.data,
      statistics: {
        elapsedMs: (body.statistics?.elapsed ?? 0) * 1000,
        rowsRead: body.statistics?.rows_read ?? 0,
        bytesRead: body.statistics?.bytes_read ?? 0,
        rowsReturned: body.data.length,
      },
    };
  }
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
  let executor: ClickHouseForwardingExecutor;

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces (TenantId String, TraceId String, ` +
        `OccurredAt DateTime64(3), Attributes Map(String, String), ` +
        `CapturedInput String, CapturedOutput String) ENGINE = MergeTree ORDER BY TraceId`,
    });
    // The trace-ids twin a page pass reads, as provisioned beside a latest-in-order view.
    await client.command({
      query:
        `CREATE VIEW ${DATABASE}.traces__ids AS SELECT * FROM ${DATABASE}.traces ` +
        `WHERE TraceId IN {lwql_trace_ids:Array(String)}`,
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
      ].map((row) => ({ TenantId: "project_1", CapturedOutput: "", ...row })),
    });
    // The restricted identity resolves unqualified names in the LangWatchQL database.
    inDatabase = createClient({ url: clickHouseUrl, database: DATABASE });
    executor = new ClickHouseForwardingExecutor(inDatabase);
  });

  afterAll(async () => {
    await inDatabase?.close();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  function langWatchQLService() {
    return createLangWatchQLService({
      executor,
      database: DATABASE,
      releaseFlags: ({ flag }) => Promise.resolve(flag === "release_lwql_require_time_bound"),
    });
  }

  function serviceOver(plan: MonitorMatchPlan) {
    return serviceWith({ describeQuery: async () => ({ valid: true, matchPlan: plan }) });
  }

  /** The monitor module itself, describing drafts through the real LangWatchQL policy. */
  function describedByMonitors(): Pick<MonitorApi, "describeQuery"> {
    const describe = describeLangWatchQLStatementWith({
      langWatchQL: langWatchQLService(),
      protections: PROTECTIONS,
    });
    return monitorsOverMemory({
      evaluators: createApiFixture<EvaluatorApi>(),
      seed: [],
      analytics: createApiFixture<AnalyticsApi>({ describeLangWatchQLStatement: describe }),
      enabledFlags: ["release_online_evaluations_foundations"],
    });
  }

  function serviceWith(monitors: Pick<MonitorApi, "describeQuery">) {
    const langWatchQL = langWatchQLService();
    return OnlineEvaluationEstimateService.create({
      analytics: {
        resolveRunCaller: async ({ projectId }) => ({
          project: { id: projectId, lwqlKey: "estimate-test-key" },
          protections: PROTECTIONS,
        }),
        executeLangWatchQLPass: (input) => langWatchQL.executePass(input),
      },
      monitors,
      modelProviders: { estimateCost: ({ promptTokens }) => (promptTokens ?? 0) * 1e-6 },
      editorFlag: { isOn: async () => true },
      cache: MemoryOnlineEvaluationEstimateCacheRepository.create(),
      now: () => NOW,
    });
  }

  /** @scenario "The counts run through LangWatchQL against ClickHouse" */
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
  /** @scenario "A batch draft is described with a nominal schedule" */
  it("describes a batch draft through the monitor module and counts over its own window", async () => {
    const service = serviceWith(describedByMonitors());

    const estimate = await service.estimate(
      {
        projectId: "project_1",
        level: "batch",
        query:
          "SELECT TraceId FROM traces WHERE Attributes['team'] = 'support' " +
          "AND OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
        engine: { kind: "code" },
      },
      { id: "user_1" },
    );

    if (!estimate.valid) throw new Error(JSON.stringify(estimate.issues));
    expect(estimate.window.days).toBe(7);
    expect(estimate.matched.perDay).toBeCloseTo(2 / 7);
  });
});
