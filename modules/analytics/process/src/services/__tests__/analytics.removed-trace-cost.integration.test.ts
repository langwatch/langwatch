/**
 * ADR-217 §4: an archived trace keeps its cost in every cost chart, a trace deleted forever only
 * in the ungrouped total the rollup holds, and neither is counted, over the shipped schema.
 * Spec: modules/trace/specs/trace-removal.feature
 * @vitest-environment node
 */
import type { ClickHouseClient } from "@clickhouse/client";
import {
  type AnalyticsTimeseriesBucket,
  type AnalyticsTimeseriesInput,
  extractGroupTotals,
  extractSeriesPoints,
} from "@langwatch/analytics-contract";
import { tenantScopeKeepingArchivedTraces } from "@langwatch/clickhouse-client";
import { InProcessTenantStatementLimiter } from "@langwatch/limiter";
import { traceRemovalReadsOverMemory } from "@langwatch/trace-process/testing";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../__tests__/migrated-clickhouse.harness.ts";
import { analyticsTestAuthz } from "../../repositories/__tests__/analytics-proof.fixture.ts";
import { NullAnalyticsEvaluationRepository } from "../../repositories/analytics-persistence.repository.ts";
import {
  clickHouseQueryClientOver,
  ownProjectReaderOver,
} from "../../repositories/clickhouse/__tests__/support/clickhouse-query-client.support.ts";
import { ClickHouseAnalyticsRepository } from "../../repositories/clickhouse/clickhouse.analytics.repository.ts";
import { AnalyticsService } from "../analytics.service.ts";

type Series = AnalyticsTimeseriesInput["series"][number];

const run = nanoid();
/** One project whose second trace is archived, one whose second trace is deleted forever. */
const archiving = `test-analytics-archived-cost-${run}`;
const deleting = `test-analytics-deleted-cost-${run}`;
const PROJECTS = [archiving, deleting] as const;
const KEPT = `kept-${run}`;
const REMOVED = `removed-${run}`;
const USER = "u-1";
const KEPT_COST = 0.25;
const REMOVED_COST = 0.4;
const COST: Series = { metric: "performance.total_cost", aggregation: "sum" };
const TRACES: Series = { metric: "metadata.trace_id", aggregation: "cardinality" };
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE = Math.floor((Date.now() - 60 * 60 * 1000) / 60_000) * 60_000;
const T0 = MINUTE + 5_000;
const SEEDED_TABLES = ["trace_analytics", "trace_analytics_rollup", "trace_removals"] as const;
const settings = { async_insert: 0, wait_for_async_insert: 0 } as const;

let ch: ClickHouseClient;
let analytics: AnalyticsService;

function slimRow({ project, traceId, cost }: { project: string; traceId: string; cost: number }) {
  return {
    TenantId: project,
    UserId: USER,
    TraceId: traceId,
    Version: "v1",
    OccurredAt: new Date(T0),
    CreatedAt: new Date(T0),
    UpdatedAt: new Date(T0),
    TraceName: "",
    Origin: "",
    Models: [],
    Labels: [],
    TotalCost: cost,
    NonBilledCost: 0,
    TotalDurationMs: 100,
    HasError: false,
    Attributes: {},
    // A trace with a span, not a row carrying dimensions alone.
    SpanCount: 1,
  };
}

/** The minute both traces landed in, as the rollup folds them: no trace id, only sums. */
function rollupRow(project: string) {
  return {
    TenantId: project,
    BucketStart: new Date(MINUTE),
    Model: "",
    SpanType: "",
    SpanCount: 2,
    TraceCount: 2,
    ErrorCount: 0,
    CostSum: KEPT_COST + REMOVED_COST,
    NonBilledCostSum: 0,
    DurationSum: 0,
    PromptTokensSum: 0,
    CompletionTokensSum: 0,
    CacheReadTokensSum: 0,
    CacheWriteTokensSum: 0,
    ReasoningTokensSum: 0,
  };
}

function removalRow({ project, state }: { project: string; state: "archived" | "deleted" }) {
  return {
    TenantId: project,
    TraceId: REMOVED,
    State: state,
    OccurredAt: new Date(T0),
    RemovedAt: new Date(T0 + 1_000),
    RemovedByUserId: "user-ana",
    EraseAt: new Date(T0 + 90 * DAY_MS),
    RequestId: "",
    UpdatedAt: new Date(T0 + 1_000),
  };
}

/** A whole-range chart of one series over the project's last day. */
async function chart({
  project,
  series,
  groupBy,
}: {
  project: string;
  series: Series;
  groupBy?: string;
}): Promise<AnalyticsTimeseriesBucket[]> {
  const { currentPeriod } = await analytics.getTimeseries({
    projectId: project,
    startDate: T0 - DAY_MS,
    endDate: T0 + DAY_MS,
    filters: {},
    series: [series],
    groupBy,
    timeScale: "full",
    timeZone: "UTC",
  });
  return currentPeriod;
}

/** The project's one ungrouped number for a series. */
async function totalOf({ project, series }: { project: string; series: Series }): Promise<number> {
  const buckets = await chart({ project, series });
  const points = extractSeriesPoints(buckets, `0/${series.metric}/${series.aggregation}`);
  return points.reduce((sum, { value }) => sum + value, 0);
}

/** Each user's cost, from a chart grouped by user, in whole cents. */
async function centsByUserOf(project: string): Promise<{ label: string; value: number }[]> {
  const groupBy = "metadata.user_id";
  const buckets = await chart({ project, series: COST, groupBy });
  return extractGroupTotals(buckets, "0/performance.total_cost/sum", groupBy).map(
    ({ label, value }) => ({ label, value: Math.round(value * 100) }),
  );
}

beforeAll(async () => {
  ch = (await startMigratedClickHouse()).client;
  const removals = traceRemovalReadsOverMemory();
  await removals.record({ projectId: archiving, traceId: REMOVED, state: "archived" });
  await removals.record({ projectId: deleting, traceId: REMOVED, state: "deleted" });
  analytics = AnalyticsService.create({
    repository: ClickHouseAnalyticsRepository.create({ clickhouse: clickHouseQueryClientOver(ch) }),
    evaluationRepository: NullAnalyticsEvaluationRepository.create(),
    authz: analyticsTestAuthz(),
    protectionsFor: async () => ({ canSeeCapturedInput: true }),
    tenantLimiter: new InProcessTenantStatementLimiter({
      maxConcurrent: 4,
      maxQueued: 64,
      waitTimeoutMs: 45_000,
      metricsInstance: "analytics-removed-trace-cost-test",
      overloadErrorFactory: { create: ({ cause }: { cause: unknown }) => cause },
    }),
    removedTraceHolders: removals.api,
  });
  await ch.insert({
    table: "trace_analytics",
    values: PROJECTS.flatMap((project) => [
      slimRow({ project, traceId: KEPT, cost: KEPT_COST }),
      slimRow({ project, traceId: REMOVED, cost: REMOVED_COST }),
    ]),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  await ch.insert({
    table: "trace_analytics_rollup",
    values: PROJECTS.map(rollupRow),
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
  await ch.insert({
    table: "trace_removals",
    values: [
      removalRow({ project: archiving, state: "archived" }),
      removalRow({ project: deleting, state: "deleted" }),
    ],
    format: "JSONEachRow",
    clickhouse_settings: settings,
  });
}, 240_000);

afterAll(async () => {
  if (!ch) return;
  for (const tenantId of PROJECTS) {
    await deleteMigratedTenantRows({ client: ch, tenantId, tables: SEEDED_TABLES });
  }
});

describe("analytics for a project holding an archived trace", () => {
  /** @scenario "A cost chart keeps an archived trace's cost but lists no archived trace" */
  it("keeps the archived trace's cost in the total cost chart", async () => {
    expect(await totalOf({ project: archiving, series: COST })).toBeCloseTo(
      KEPT_COST + REMOVED_COST,
      6,
    );
  });

  /** @scenario "A cost chart grouped by user still counts an archived trace's cost" */
  it("keeps the archived trace's cost in the cost chart grouped by user", async () => {
    expect(await centsByUserOf(archiving)).toEqual([{ label: USER, value: 65 }]);
  });

  /** @scenario "A cost chart keeps an archived trace's cost but lists no archived trace" */
  it("leaves the archived trace out of a chart counting traces", async () => {
    expect(await totalOf({ project: archiving, series: TRACES })).toBe(1);
  });

  /** @scenario "A read that lists or names traces cannot keep archived traces" */
  it("refuses a read that lists its traces under the marker that keeps archived ones", async () => {
    const reader = ownProjectReaderOver({ client: ch, projectId: archiving });
    const marker = tenantScopeKeepingArchivedTraces("OccurredAt");

    await expect(
      reader.query({
        query: `SELECT TraceId, sum(TotalCost) AS cost FROM trace_analytics WHERE ${marker} GROUP BY TraceId`,
        format: "JSONEachRow",
      }),
    ).rejects.toMatchObject({ violation: { kind: "keep-archived-output", name: "TraceId" } });
  });
});

describe("analytics for a project whose trace is deleted forever", () => {
  /** @scenario "A trace deleted forever leaves the grouped cost chart but stays in the total" */
  it("leaves the grouped cost chart at once, and stays in the total after its rows go", async () => {
    expect(await centsByUserOf(deleting)).toEqual([{ label: USER, value: 25 }]);
    expect(await totalOf({ project: deleting, series: COST })).toBeCloseTo(
      KEPT_COST + REMOVED_COST,
      6,
    );

    await ch.command({
      query:
        "DELETE FROM trace_analytics WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}",
      query_params: { tenantId: deleting, traceId: REMOVED },
    });

    expect(await centsByUserOf(deleting)).toEqual([{ label: USER, value: 25 }]);
    expect(await totalOf({ project: deleting, series: COST })).toBeCloseTo(
      KEPT_COST + REMOVED_COST,
      6,
    );
  });
});
