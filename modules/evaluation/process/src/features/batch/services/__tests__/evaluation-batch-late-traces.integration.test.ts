/**
 * @vitest-environment node
 * A trace that arrives after its batch window ran, over ClickHouse: the windows are kept between
 * two clock ticks, and each pass reads a scratch `traces` table cut at the window. ADR-261.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type {
  AnalyticsApi,
  LangWatchQLPassInput,
  LangWatchQLProtections,
  LangWatchQLTimeWindow,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationTopicsChannel } from "../../../../channels/memory/memory.evaluation-topics.channel.ts";
import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { EvaluationBatchLateTracesService } from "../evaluation-batch-late-traces.service.ts";
import { EvaluationBatchRunService } from "../evaluation-batch-run.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const DATABASE = `late_batch_${generate("test").toString().toLowerCase()}`;
const MONITOR = "monitor-late-batch";
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const QUERY =
  "SELECT TraceId, CapturedInput AS question FROM traces " +
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} " +
  "AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}";

const at = (dayAndTime: string) => Date.parse(`2026-12-${dayAndTime}:00.000Z`);

/** The statement with its period parameters bound to the window, as the pass binds them. */
function boundTo(sql: string, timeWindow: LangWatchQLTimeWindow | undefined): string {
  if (!timeWindow) throw new Error("A batch pass is always bound to its window");
  const instant = (iso: string) => `fromUnixTimestamp64Milli(toInt64(${Date.parse(iso)}), 'UTC')`;
  return sql
    .replace("{dashboard_context_period_start:DateTime64(3)}", instant(timeWindow.start))
    .replace("{dashboard_context_period_end:DateTime64(3)}", instant(timeWindow.end));
}

describe.skipIf(!clickHouseUrl)("a trace that arrives after its batch window ran", () => {
  let client: ClickHouseClient;
  let project: string;
  let arrivals: { traceId: string; occurredAtMs: number; arrivedAtMs: number }[];

  async function rowsOf(sql: string, params: Record<string, unknown> = {}) {
    const result = await client.query({
      query: `WITH traces AS (SELECT * FROM ${DATABASE}.uploaded WHERE TenantId = {tenant:String}) ${sql}`,
      format: "JSONEachRow",
      query_params: { tenant: project, ...params },
    });
    return (await result.json()) as Record<string, unknown>[];
  }

  const analytics = createApiFixture<AnalyticsApi>({
    executeLangWatchQL: async () => ({ columns: [], rows: [] }) as never,
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "batch-key" }),
    resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
    assertLangWatchQLWithinBounds: async () => undefined,
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    executeLangWatchQLPass: async (input: LangWatchQLPassInput) => {
      const own = boundTo(input.sql, input.timeWindow);
      if (input.pass.kind === "count") {
        const [row] = await rowsOf(`SELECT count() AS total FROM (${own})`);
        return { columns: [], rows: [{ total: Number(row?.total) }] } as never;
      }
      const rows = await rowsOf(`SELECT TraceId FROM (${own}) ORDER BY TraceId LIMIT 1000`);
      return { columns: [], rows } as never;
    },
    hydrateLangWatchQLTextPage: async ({ sql, traceIds, timeWindow }) => ({
      rows: await rowsOf(
        `SELECT * FROM (${boundTo(sql, timeWindow)}) WHERE TraceId IN {ids:Array(String)}`,
        { ids: [...traceIds] },
      ),
      isComplete: true,
    }),
  });

  async function upload({
    trace,
    occurredAtMs,
    arrivedAtMs,
  }: {
    trace: string;
    occurredAtMs: number;
    arrivedAtMs: number;
  }) {
    arrivals.push({ traceId: trace, occurredAtMs, arrivedAtMs });
    await client.insert({
      table: `${DATABASE}.uploaded`,
      format: "JSONEachRow",
      values: [
        {
          TenantId: project,
          TraceId: trace,
          OccurredAt: new Date(occurredAtMs).toISOString().replace("T", " ").replace("Z", ""),
          CapturedInput: "a refund please",
        },
      ],
    });
  }

  /** One evaluation's batch clock, its recorded windows kept from tick to tick. */
  function clockOf(cron: string) {
    const sent: ExecuteEvaluationCommandData[] = [];
    const clock = { now: 0 };
    const monitor = buildMonitor({
      id: MONITOR,
      projectId: project,
      executionMode: "ON_MESSAGE",
      enabled: true,
      level: "batch",
      query: QUERY,
      matchPlan: {
        version: 2,
        mode: "scheduled",
        conditions: [],
        end: null,
        reads: [],
        dependsOn: [],
        variables: [{ name: "question", appFunction: null, text: "CapturedInput", source: null }],
      },
      schedule: { cron, timezone: "UTC" },
    });
    const windows = MemoryEvaluationBatchWindowRepository.create();
    const lateTraces = EvaluationBatchLateTracesService.create({
      windows,
      analytics,
      traces: createApiFixture<TraceApi>({
        findLateArrivals: async ({ windows: read }) =>
          read.flatMap(({ startMs, endMs, readAtMs }) =>
            arrivals
              .filter(({ occurredAtMs: at }) => at >= startMs && at < endMs)
              .filter(({ arrivedAtMs }) => arrivedAtMs >= readAtMs)
              .map(({ traceId }) => ({ traceId, windowEndMs: endMs })),
          ),
      }),
      results: {
        findBatchConversationIds: async () => [],
        findBatchCounts: async ({ periodEndsMs }) => periodEndsMs.map(() => null),
        findBatchCappedTraceIds: async () => [],
        findBatchTraceIds: async ({ periodEndMs, traceIds }) =>
          sent
            .filter((item) => item.batch?.periodEndMs === periodEndMs)
            .flatMap((item) => (traceIds.includes(item.traceId) ? [item.traceId] : [])),
      },
    });
    const service = EvaluationBatchRunService.create({
      windows,
      lateTraces,
      flag: { isOnStrictly: async () => true },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      analytics,
      budgets: { check: async () => ({ kind: "may_run" }) },
      costs: { recordCost: async () => "cost" },
      confirmedOrganization: { allowsUnattendedSpend: async () => true },
      models: { findModelToCall: async () => null },
      topics: MemoryEvaluationTopicsChannel.create(),
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => clock.now,
    });
    const runAt = async (nowMs: number) => {
      clock.now = nowMs;
      await service.runMonitor({ projectId: project, monitorId: MONITOR });
    };
    const judged = () =>
      sent.map(({ traceId, batch }) => [traceId, new Date(batch!.periodEndMs).toISOString()]);
    return { runAt, judged };
  }

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.uploaded (TenantId String, TraceId String, ` +
        "OccurredAt DateTime64(3, 'UTC'), CapturedInput String) ENGINE = MergeTree ORDER BY TraceId",
    });
  });

  beforeEach(() => {
    arrivals = [];
    project = `project_late_batch_${generate("test").toString().toLowerCase()}`;
  });

  afterAll(async () => {
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  /** @scenario "A batch evaluation judges a trace that arrived after its window ran" */
  it("judges yesterday's trace, uploaded at noon, on a daily schedule", async () => {
    const { runAt, judged } = clockOf("0 0 * * *");
    await runAt(at("17T00:01"));
    await runAt(at("18T00:01"));
    await upload({ trace: "yesterday", occurredAtMs: at("17T15:00"), arrivedAtMs: at("18T12:00") });

    await runAt(at("18T12:30"));
    await runAt(at("19T00:01"));
    await runAt(at("20T00:01"));

    expect(judged()).toEqual([["yesterday", "2026-12-18T00:00:00.000Z"]]);
  });

  /** @scenario "A batch evaluation judges a trace that arrived after its window ran" */
  it("judges yesterday's trace, uploaded at noon, on an hourly schedule", async () => {
    const { runAt, judged } = clockOf("0 * * * *");
    await runAt(at("17T15:01"));
    await runAt(at("17T16:01"));
    await upload({ trace: "yesterday", occurredAtMs: at("17T15:30"), arrivedAtMs: at("18T12:00") });

    await runAt(at("18T12:01"));
    await runAt(at("18T13:01"));

    expect(judged()).toEqual([["yesterday", "2026-12-17T16:00:00.000Z"]]);
  });

  /** @scenario "A batch evaluation judges a trace that arrived after its window ran" */
  it("judges a Saturday trace uploaded on Sunday on a weekly schedule", async () => {
    const { runAt, judged } = clockOf("0 0 * * 1");
    await runAt(at("14T00:01"));
    await upload({ trace: "saturday", occurredAtMs: at("19T15:00"), arrivedAtMs: at("20T10:00") });

    await runAt(at("21T00:01"));

    expect(judged()).toEqual([["saturday", "2026-12-21T00:00:00.000Z"]]);
  });

  /** @scenario "A batch evaluation judges a trace that arrived after its window ran" */
  it("judges a Sunday trace uploaded on Monday on a weekly schedule", async () => {
    const { runAt, judged } = clockOf("0 0 * * 1");
    await runAt(at("14T00:01"));
    await runAt(at("21T00:01"));
    await upload({ trace: "sunday", occurredAtMs: at("20T15:00"), arrivedAtMs: at("21T10:00") });

    await runAt(at("21T12:00"));
    await runAt(at("28T00:01"));

    expect(judged()).toEqual([["sunday", "2026-12-21T00:00:00.000Z"]]);
  });
});
