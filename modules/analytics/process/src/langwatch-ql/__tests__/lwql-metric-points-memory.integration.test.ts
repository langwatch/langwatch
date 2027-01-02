/**
 * @vitest-environment node
 * metric_points read as the service sends it under two fifths of the 1 GB cap: a week behind one
 * and eight weeks of points, a read with no time bound, and a week retried and replayed unmerged.
 * @see modules/analytics/specs/lwql-metric-points-memory.feature
 */
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LangWatchQLFlooredReadService } from "../../services/langwatch-ql-floored-read.service.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { limitsAt, mib, readQueryLogRun, type Run } from "./stock-widgets-measurement.ts";

const viewProvisioning = LangWatchQLViewProvisioningService.create();
const capabilities = LangWatchQLCapabilityService.create();
const flooredRead = LangWatchQLFlooredReadService.create();

const VIEWS = LWQL_VIEW_CATALOG.filter((view) => view.name === "metric_points");
/** Production's cap, and its budgets with it, in the proportion `SERIES` is to fifty series. */
const MEMORY_CAP_BYTES = (DEFAULT_LWQL_RESOURCE_LIMITS.maxMemoryUsageBytes * 2) / 5;
/** FINAL peaks near 8 MiB here with merges stopped; the budget leaves room for noise. */
const MEMORY_BUDGET_BYTES = 48 * 2 ** 20;
/** Eight times the history may not double the peak. */
const HISTORY_GROWTH = 2;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
const WINDOW_END = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
const WINDOW_START = WINDOW_END - WEEK_MS;
/** Series a tenant exports, a point a minute each (the OpenTelemetry SDK's default interval). */
const SERIES = 20;
const POINTS_PER_WEEK = SERIES * 7 * 24 * 60;
/** Every fifth series is a gauge (kind 3 below). */
const GAUGE_SERIES = SERIES / 5;
/** The usage widget's rows: a week of hours, three sum metrics. */
const USAGE_ROWS = 7 * 24 * 3;

type Tenant = { name: string; weeks: number; tenantId: string; keyHash: string };

const tenantOf = ({ name, weeks }: { name: string; weeks: number }): Tenant => {
  const tenantId = `metric-points-memory-${name}`;
  const keyHash = capabilities.tenantCapability({ secret: `raw-lwql-key-${tenantId}-DO-NOT-LOG` });
  return { name, weeks, tenantId, keyHash };
};

/** One week of points written once, the clean answer a retried week must equal. */
const WRITTEN_ONCE = tenantOf({ name: "1w", weeks: 1 });
/** Eight weeks, about 1.6 million points: past what a whole-history IN holds under the cap. */
const LONGEST = tenantOf({ name: "8w", weeks: 8 });
/** The same last week of points, behind none and seven older weeks. */
const GROWTH = [WRITTEN_ONCE, LONGEST];
/** One week, some points accepted again later (values shifted) and some replayed. */
const RETRIED = tenantOf({ name: "retried", weeks: 1 });
const TENANTS = [WRITTEN_ONCE, LONGEST, RETRIED];

const at = (time: number) => new Date(time).toISOString().slice(0, 23).replace("T", " ");

/**
 * One week of OpenTelemetry-shaped points: three delta sums, a gauge and an explicit-bucket
 * histogram a series, each a point a minute back from the window's end, with resource and point
 * attributes. `every`, `valueShift` and `acceptedShiftMs` write a copy of some of them.
 */
function seedWeek({
  facts,
  tenant,
  week,
  every = 1,
  valueShift = 0,
  acceptedShiftMs = 0,
}: {
  facts: string;
  tenant: Tenant;
  week: number;
  every?: number;
  valueShift?: number;
  acceptedShiftMs?: number;
}): string {
  const id = tenant.tenantId;
  return `INSERT INTO ${facts}.metric_data_points
    (TenantId, PointId, SeriesId, ResourceAttributesJson, ResourceAttributeKeys, ScopeName,
     ScopeVersion, MetricName, MetricUnit, MetricKind, AggregationTemporality, IsMonotonic,
     PointAttributesJson, PointAttributeKeys, StartTimeUnixNano, TimeUnixNano, TimeUnixMs,
     ValueType, ValueDouble, Count, Sum, Min, Max, ExplicitBounds, BucketCounts,
     CanonicalPayload, OccurredAt, AcceptedAt, DedupVersion)
  SELECT '${id}',
    concat(hex(sipHash128('${id}', 'point', number)), hex(sipHash128('${id}', number))),
    concat(hex(sipHash128('${id}', 'series', s)), hex(sipHash128('${id}', s))),
    concat('{"service.name":"claude-code","os.type":"darwin","user.id":"user-', toString(s % 13), '"}'),
    ['service.name', 'os.type', 'user.id'],
    'com.anthropic.claude_code', '2.0.0',
    ['claude_code.token.usage', 'claude_code.cost.usage', 'claude_code.active_time.total',
     'process.memory.usage', 'http.client.duration'][kind + 1],
    ['tokens', 'USD', 's', 'By', 'ms'][kind + 1],
    ['sum', 'sum', 'sum', 'gauge', 'histogram'][kind + 1],
    ['delta', 'delta', 'delta', '', 'delta'][kind + 1],
    if(kind < 3, true, NULL),
    concat('{"model":"claude-opus","type":"', ['input', 'output', 'cacheRead', 'cacheCreation'][s % 4 + 1],
      '","session.id":"session-', toString(s), '"}'),
    ['model', 'type', 'session.id'],
    toUInt64(toUnixTimestamp64Milli(time) - 60000) * 1000000,
    toUInt64(toUnixTimestamp64Milli(time)) * 1000000,
    time,
    if(kind = 4, 'histogram', 'double'),
    if(kind = 4, NULL, toFloat64(number % 997) + ${valueShift}),
    if(kind = 4, toUInt64(number % 50 + 1), NULL),
    if(kind = 4, toFloat64(number % 5000) + ${valueShift}, NULL),
    if(kind = 4, 1.0, NULL),
    if(kind = 4, toFloat64(number % 5000), NULL),
    if(kind = 4, [0, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000], []),
    if(kind = 4, arrayMap(i -> toUInt64((number + i) % 7), range(16)), []),
    concat('{"point":', toString(number), ',"series":', toString(s), '}'),
    time, time + toIntervalMillisecond(${acceptedShiftMs}),
    18446744073709551615 - toUInt64(toUnixTimestamp64Milli(time) + ${acceptedShiftMs})
  FROM (
    SELECT number, number % ${SERIES} AS s, s % 5 AS kind,
      toDateTime64('${at(WINDOW_END)}', 3) - toIntervalMinute(intDiv(number, ${SERIES}) + 1) AS time
    FROM numbers(${week * POINTS_PER_WEEK}, ${POINTS_PER_WEEK})
    WHERE number % ${every} = 0
  )`;
}

/** The dashboard period's usage per hour and metric. */
const USAGE_SQL = `
  SELECT toStartOfHour(TimeUnixMs) AS Hour, MetricName, round(sum(ValueDouble), 2) AS Total
  FROM metric_points
  WHERE MetricKind = 'sum'
    AND TimeUnixMs >= {dashboard_context_period_start:DateTime}
    AND TimeUnixMs < {dashboard_context_period_end:DateTime}
  GROUP BY Hour, MetricName
  ORDER BY Hour, MetricName
`;
/** The dashboard period's histogram: observations, mean and bucket counts per metric. */
const HISTOGRAM_SQL = `
  SELECT MetricName, sum(Count) AS Observations, round(sum(Sum) / sum(Count), 3) AS Mean,
    sumForEach(BucketCounts) AS Buckets
  FROM metric_points
  WHERE MetricKind = 'histogram'
    AND TimeUnixMs >= {dashboard_context_period_start:DateTime}
    AND TimeUnixMs < {dashboard_context_period_end:DateTime}
  GROUP BY MetricName
  ORDER BY MetricName
`;
/** No time bound: each gauge series' latest reading. */
const LATEST_SQL = `
  SELECT SeriesId, max(TimeUnixMs) AS At, argMax(ValueDouble, TimeUnixMs) AS Value
  FROM metric_points
  WHERE MetricName = 'process.memory.usage'
  GROUP BY SeriesId
  ORDER BY SeriesId
`;
const QUERIES = { usage: USAGE_SQL, histograms: HISTOGRAM_SQL, latest: LATEST_SQL };
type Query = keyof typeof QUERIES;
const PARAMETERS = {
  dashboard_context_period_start: new Date(WINDOW_START).toISOString(),
  dashboard_context_period_end: new Date(WINDOW_END).toISOString(),
};

type Measured = Run & { rows: Record<string, unknown>[] };

describe("given tenants exporting twenty metric series a point a minute", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  const runs = new Map<string, Promise<Measured>>();
  let runCount = 0;

  /** One run as the service sends it, its cost from the query log, once per tenant and query. */
  function measured({ tenant, query }: { tenant: Tenant; query: Query }): Promise<Measured> {
    const key = `${tenant.name}:${query}`;
    const sql = QUERIES[query];
    const known = runs.get(key);
    if (known) return known;
    runCount += 1;
    const projectIds = [`${tenant.tenantId}-${WINDOW_END}-run-${runCount}`];
    const pending = (async () => {
      let rows: Record<string, unknown>[] = [];
      let refusal: string | undefined;
      try {
        const result = await flooredRead.execute({
          executor,
          request: { sql, parameters: PARAMETERS, tenantCapability: tenant.keyHash, projectIds },
          database: harness.names.database,
          views: VIEWS,
        });
        rows = result.rows as Record<string, unknown>[];
      } catch (error) {
        refusal = String((error as { code?: unknown } | null)?.code ?? error);
      }
      const run = await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) });
      return { ...run, rows, ...(refusal === undefined ? {} : { refusal }) };
    })();
    runs.set(key, pending);
    return pending;
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "metric-points-memory",
      facts: "migrated",
      server: "native-when-configured",
    });
    const { names, factDatabase: facts } = harness;
    await harness.applyAsAdmin(
      viewProvisioning.setupStatements({
        names,
        sourceDatabase: facts,
        views: VIEWS,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    );
    await harness.applyAccessModel({
      views: VIEWS,
      sourceDatabase: facts,
      limits: limitsAt(MEMORY_CAP_BYTES),
    });
    await harness.admin.insert({
      table: `${facts}.${names.keyMapTable}`,
      format: "JSONEachRow",
      values: TENANTS.map(({ keyHash, tenantId }) => ({ KeyHash: keyHash, TenantId: tenantId })),
    });
    // Unmerged parts: every copy below stays a version of its own until a read collapses it.
    await harness.applyAsAdmin([`SYSTEM STOP MERGES ${facts}.metric_data_points`]);
    await harness.applyAsAdmin(
      TENANTS.flatMap((tenant) =>
        Array.from({ length: tenant.weeks }, (_, week) => seedWeek({ facts, tenant, week })),
      ),
    );
    await harness.applyAsAdmin([
      seedWeek({
        facts,
        tenant: RETRIED,
        week: 0,
        every: 7,
        valueShift: 1_000,
        acceptedShiftMs: MINUTE_MS,
      }),
      seedWeek({ facts, tenant: RETRIED, week: 0, every: 11 }),
    ]);
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: names.database,
        tenantSetting: names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    const settled = await Promise.all(
      [...runs.entries()].map(async ([key, pending]) => [key, await pending] as const),
    );
    console.table(
      settled.map(([key, run]) => ({
        key,
        peakMiB: mib(run.peakBytes),
        code: run.exceptionCode,
        ms: run.durationMs,
        rowsRead: run.rowsRead,
        rows: run.rows.length,
        refusal: run.refusal ?? "-",
      })),
    );
    await harness?.applyAsAdmin([`SYSTEM START MERGES ${harness.factDatabase}.metric_data_points`]);
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  describe("when each tenant's dashboard reads its week of usage", () => {
    /** @scenario "A dashboard's week of metric points is read within the memory cap however long the history" */
    it.each(GROWTH)(
      "answers the $name tenant's week within the budget",
      async (tenant) => {
        const run = await measured({ tenant, query: "usage" });
        const context = `code ${run.exceptionCode} at ${mib(run.peakBytes)} MiB`;

        expect(run.exceptionCode, context).toBe(0);
        expect(run.refusal, context).toBeUndefined();
        expect(run.peakBytes, context).toBeLessThan(MEMORY_BUDGET_BYTES);
        expect(run.peakBytes).toBeLessThan(MEMORY_CAP_BYTES);
        expect(run.rows).toHaveLength(USAGE_ROWS);
      },
      300_000,
    );

    /** @scenario "A dashboard's week of metric points is read within the memory cap however long the history" */
    it("peaks less than twice as high behind eight times the history", async () => {
      const shortest = await measured({ tenant: WRITTEN_ONCE, query: "usage" });
      const longest = await measured({ tenant: LONGEST, query: "usage" });
      const context = `peaks ${mib(shortest.peakBytes)} / ${mib(longest.peakBytes)} MiB, code ${longest.exceptionCode}`;

      expect(longest.exceptionCode, context).toBe(0);
      expect(longest.peakBytes, context).toBeLessThan(shortest.peakBytes * HISTORY_GROWTH);
    }, 300_000);

    /** @scenario "A dashboard's week of metric points is read within the memory cap however long the history" */
    it("reads about the week's rows behind eight weeks of history", async () => {
      const run = await measured({ tenant: LONGEST, query: "usage" });

      expect(run.rowsRead, `read ${run.rowsRead} rows`).toBeLessThan(2 * POINTS_PER_WEEK);
    }, 300_000);
  });

  describe("when the longest tenant reads with no time bound", () => {
    /** @scenario "A metric_points read with no time bound answers within the memory cap where no window is required" */
    it("answers each gauge series' latest reading under the cap", async () => {
      const run = await measured({ tenant: LONGEST, query: "latest" });
      const context = `code ${run.exceptionCode} at ${mib(run.peakBytes)} MiB`;

      expect(run.exceptionCode, context).toBe(0);
      expect(run.refusal, context).toBeUndefined();
      expect(run.peakBytes).toBeLessThan(MEMORY_CAP_BYTES);
      expect(run.rows).toHaveLength(GAUGE_SERIES);
    }, 300_000);
  });

  describe("given a week whose points were retried and replayed before any merge", () => {
    /** @scenario "A retried or replayed metric point is counted once" */
    it.each<Query>(["usage", "histograms"])(
      "answers its week of %s as if each point were written once",
      async (query) => {
        const once = await measured({ tenant: WRITTEN_ONCE, query });
        const retried = await measured({ tenant: RETRIED, query });

        expect(once.exceptionCode).toBe(0);
        expect(retried.exceptionCode).toBe(0);
        expect(once.rows.length).toBeGreaterThan(0);
        expect(retried.rows).toEqual(once.rows);
      },
      300_000,
    );
  });
});
