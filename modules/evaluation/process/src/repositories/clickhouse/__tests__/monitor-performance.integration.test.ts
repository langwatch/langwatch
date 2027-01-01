/**
 * @vitest-environment node
 * @see specs/analytics/evaluation-pass-rate-consistency.feature
 * @see modules/evaluation/specs/category-evaluator-performance.feature
 * @see modules/analytics/specs/evaluation-charts-match-results.feature
 * The Online Evaluations table loads every monitor's trend in one bounded ClickHouse read.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { analyticsComparisonWindow } from "@langwatch/analytics-contract";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import { generate } from "@langwatch/ksuid";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buildSeedMatrix,
  deleteSeededTenantRows,
  type SeededEvaluation,
  seedMonitorPerformance,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { MonitorPerformanceService } from "../../../features/monitors/services/monitor-performance.service.ts";
import { ClickHouseEvaluationSession } from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const DAY_MS = 24 * 60 * 60 * 1000;
const tenantId = `test-monitor-performance-${generate("test").toString()}`;
const scoreEvaluatorId = `${tenantId}-score`;
const guardrailEvaluatorId = `${tenantId}-guardrail`;
const categoryEvaluatorId = `${tenantId}-category`;
const endMs = Date.now();
const currentStartMs = endMs - 7 * DAY_MS;
// The window analytics compares against, from the rule its contract publishes.
const previousStartMs = analyticsComparisonWindow({
  start: Temporal.Instant.fromEpochMilliseconds(currentStartMs),
  end: Temporal.Instant.fromEpochMilliseconds(endMs),
}).previousPeriodStart.epochMilliseconds;

let clickHouse: ClickHouseClient;
let service: MonitorPerformanceService;
let queryCount = 0;

/** The routed ClickHouse member over the migrated test server, counting its reads. */
function countingQueryClient(client: ClickHouseClient): ClickHouseQueryClient {
  const driver: QueryDriver = {
    async execute(request) {
      queryCount++;
      const result = await client.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json() };
    },
    async insert(request) {
      await client.insert({
        table: request.table,
        values: request.rows,
        format: "JSONEachRow",
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
    },
    async command(request) {
      await client.command({
        query: request.sql,
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
    },
  };
  return new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
}

const readPerformance = (
  monitors: { id: string; isGuardrail: boolean; latestPerConversation?: boolean }[],
) =>
  service.getMonitorPerformance({
    tenantId,
    monitors,
    previousStartMs,
    currentStartMs,
    endMs,
    timeZone: "UTC",
  });

/** A classifier: every result carries a label and neither a score nor a pass flag. */
function categorySeeds(): SeededEvaluation[] {
  const run = ({
    startMs,
    day,
    label,
  }: {
    startMs: number;
    day: number;
    label: string;
  }): SeededEvaluation => {
    const occurredAtMs = startMs + day * DAY_MS + DAY_MS / 2;
    return {
      traceId: `${categoryEvaluatorId}-trace-${generate("test").toString()}`,
      traceOccurredAtMs: occurredAtMs,
      scheduledAtMs: occurredAtMs,
      evaluatorId: categoryEvaluatorId,
      score: null,
      passed: null,
      label,
    };
  };

  return [
    run({ startMs: currentStartMs, day: 1, label: "resolved" }),
    run({ startMs: currentStartMs, day: 1, label: "resolved" }),
    run({ startMs: currentStartMs, day: 2, label: "resolved" }),
    run({ startMs: currentStartMs, day: 2, label: "escalated" }),
    run({ startMs: previousStartMs, day: 1, label: "resolved" }),
    run({ startMs: previousStartMs, day: 1, label: "escalated" }),
    run({ startMs: previousStartMs, day: 2, label: "escalated" }),
    run({ startMs: previousStartMs, day: 2, label: "escalated" }),
  ];
}

const callerMonitorId = `${tenantId}-caller`;

/** Two online passes, then a failed guardrail call and a failed evaluate call under the same id. */
function callerSeeds(): SeededEvaluation[] {
  const at = currentStartMs + DAY_MS + DAY_MS / 2;
  const run = (seed: Partial<SeededEvaluation>): SeededEvaluation => ({
    traceId: `${callerMonitorId}-trace-${generate("test").toString()}`,
    traceOccurredAtMs: at,
    scheduledAtMs: at,
    evaluatorId: callerMonitorId,
    score: null,
    passed: 1,
    ...seed,
  });
  return [
    run({ origin: "online" }),
    run({ origin: null }),
    run({ passed: 0, origin: null, isGuardrail: true }),
    run({ passed: 0, origin: "evaluate" }),
  ];
}

const conversationMonitorId = `${tenantId}-conversation`;

/** A Topics evaluation whose runs only failed or were skipped, and one its move sent a label to. */
const failingMonitorId = `${tenantId}-failing`;
const labelledMonitorId = `${tenantId}-labelled`;

function topicsSeeds(): SeededEvaluation[] {
  const at = currentStartMs + DAY_MS + DAY_MS / 2;
  const run = (evaluatorId: string, seed: Partial<SeededEvaluation>): SeededEvaluation => ({
    traceId: `${evaluatorId}-trace-${generate("test").toString()}`,
    traceOccurredAtMs: at,
    scheduledAtMs: at,
    evaluatorId,
    score: null,
    passed: null,
    origin: "online",
    ...seed,
  });
  return [
    run(failingMonitorId, { status: "error" }),
    run(failingMonitorId, { status: "skipped" }),
    run(labelledMonitorId, { label: "Billing", origin: "backfill" }),
  ];
}

/** One conversation judged three times on one day: failed, failed, then passed. */
function conversationSeeds(): SeededEvaluation[] {
  const at = currentStartMs + DAY_MS + DAY_MS / 2;
  return [0, 0, 1].map((passed, minute) => ({
    traceId: `${conversationMonitorId}-trace-${generate("test").toString()}`,
    traceOccurredAtMs: at,
    scheduledAtMs: at + minute * 60_000,
    evaluatorId: conversationMonitorId,
    score: null,
    passed,
    origin: "online",
    conversationId: "conversation-1",
  }));
}

describe.skipIf(!clickHouseUrl)("online evaluation monitor performance", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    await seedMonitorPerformance({
      client: clickHouse,
      tenantId,
      seeded: [
        ...buildSeedMatrix({
          tenantId,
          scoreEvaluatorId,
          guardrailEvaluatorId,
          currentStartMs,
          previousStartMs,
        }),
        ...categorySeeds(),
        ...callerSeeds(),
        ...conversationSeeds(),
        ...topicsSeeds(),
      ],
    });
    const routed = countingQueryClient(clickHouse);
    service = MonitorPerformanceService.create({
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: (tenant) => Promise.resolve(new ClickHouseEvaluationSession(routed, tenant)),
      }),
    });
  }, 180_000);

  afterAll(async () => {
    await deleteSeededTenantRows({ client: clickHouse, tenantId });
  });

  /** @scenario Performance for every monitor is read in one bounded query */
  it("loads current and previous performance with one real ClickHouse query", async () => {
    queryCount = 0;

    const performance = await readPerformance([
      { id: scoreEvaluatorId, isGuardrail: false },
      { id: guardrailEvaluatorId, isGuardrail: true },
    ]);

    expect(queryCount).toBe(1);
    expect(performance).toEqual([
      {
        monitorId: scoreEvaluatorId,
        metric: "score",
        points: [0.5, 1, 0.9],
        current: 0.725,
        previous: 0.5,
      },
      {
        monitorId: guardrailEvaluatorId,
        metric: "pass_rate",
        points: [0.5],
        current: 0.5,
        previous: 1,
      },
    ]);
  }, 60_000);

  it("returns an explicit no-data result for a monitor without runs", async () => {
    const performance = await readPerformance([{ id: `${tenantId}-empty`, isGuardrail: false }]);

    expect(performance).toEqual([
      {
        monitorId: `${tenantId}-empty`,
        metric: "score",
        points: [],
        current: null,
        previous: null,
      },
    ]);
  }, 60_000);

  /** @scenario "An online evaluation's chart leaves out evaluate and guardrail calls under its id" */
  it("counts only the monitor's own online runs, as its results list does", async () => {
    const performance = await readPerformance([{ id: callerMonitorId, isGuardrail: true }]);

    expect(performance).toEqual([
      { monitorId: callerMonitorId, metric: "pass_rate", points: [1], current: 1, previous: null },
    ]);
  }, 60_000);

  /** @scenario "The Online Evaluations trend counts a conversation-level monitor's latest result per conversation" */
  it("counts only the conversation's latest run for a conversation-level monitor", async () => {
    const latest = await readPerformance([
      { id: conversationMonitorId, isGuardrail: true, latestPerConversation: true },
    ]);
    const every = await readPerformance([{ id: conversationMonitorId, isGuardrail: true }]);

    expect(latest).toEqual([
      {
        monitorId: conversationMonitorId,
        metric: "pass_rate",
        points: [1],
        current: 1,
        previous: null,
      },
    ]);
    expect(every[0]?.current).toBeCloseTo(1 / 3, 5);
  }, 60_000);

  /** @scenario "Errors and skips of a Topics evaluation are not results" */
  it("reads no result of a monitor whose runs only failed or were skipped", async () => {
    const performance = await readPerformance([
      { id: failingMonitorId, isGuardrail: false },
      { id: labelledMonitorId, isGuardrail: false },
    ]);

    expect(performance.map(({ monitorId, current }) => [monitorId, current])).toEqual([
      [failingMonitorId, null],
      [labelledMonitorId, 1],
    ]);
  }, 60_000);

  /** @scenario "A classifier's stored results read as a distribution" */
  it("reads a classifier with no score or pass flag as a label distribution", async () => {
    const performance = await readPerformance([{ id: categoryEvaluatorId, isGuardrail: false }]);

    expect(performance).toEqual([
      {
        monitorId: categoryEvaluatorId,
        metric: "label",
        points: [],
        labels: [
          { label: "resolved", count: 3, share: 0.75, grouped: false },
          { label: "escalated", count: 1, share: 0.25, grouped: false },
        ],
        current: 0.75,
        previous: 0.25,
      },
    ]);
  }, 60_000);
});
