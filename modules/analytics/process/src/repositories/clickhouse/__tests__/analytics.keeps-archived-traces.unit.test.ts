/**
 * ADR-217 §4: which charts keep archived traces, and that the reader takes the keep-archived
 * marker on every statement they build. Spec: modules/trace/specs/trace-removal.feature
 */
import { analyticsChartGroupSchema, type AnalyticsSeries } from "@langwatch/analytics-contract";
import { expandStatement, keepingArchivedTraces } from "@langwatch/clickhouse-client";
import { describe, expect, it } from "vitest";

import {
  buildTimeseriesQuery,
  type TimeseriesQueryInput,
} from "../clickhouse.aggregation-builder.mapper.ts";
import {
  keepsArchivedTraces,
  pickAnalyticsTable,
} from "../clickhouse.analytics-route-table.mapper.ts";
import { buildRollupTimeseriesQuery } from "../clickhouse.rollup-timeseries-query.mapper.ts";
import { buildSlimTimeseriesQuery } from "../clickhouse.slim-timeseries-query.mapper.ts";

const FENCE = { own: ["p"], shared: [{ projectId: "member", from: 1, until: null }] };
const costSeries: AnalyticsSeries[] = [
  "performance.total_cost",
  "performance.cost_billed",
  "performance.cost_non_billed",
  "performance.prompt_tokens",
  "performance.completion_tokens",
  "performance.cache_read_tokens",
  "performance.cache_write_tokens",
  "performance.reasoning_tokens",
  "performance.total_tokens",
  "performance.total_processed_tokens",
].map((metric) => ({ metric, aggregation: "sum" }));
const cost: AnalyticsSeries = { metric: "performance.total_cost", aggregation: "sum" };
const byUser = { "metadata.user_id": ["u-1"] };

const FILTERINGS: Record<string, Partial<TimeseriesQueryInput>> = {
  "no filter": {},
  "a user and a label filter": { filters: { ...byUser, "metadata.labels": ["beta"] } },
  "a metadata value filter": { filters: { "metadata.value": { tier: ["gold"] } } },
  "a span model filter": { filters: { "spans.model": ["gpt-5"] } },
  "a negated filter": { filters: byUser, negateFilters: true },
  "a filter on each series": { series: costSeries.map((each) => ({ ...each, filters: byUser })) },
  "an excluded origin": { excludeOrigins: ["evaluation"] },
};
const BUILDERS: Record<string, (input: TimeseriesQueryInput) => { sql: string }> = {
  trace_analytics_rollup: buildRollupTimeseriesQuery,
  trace_analytics: buildSlimTimeseriesQuery,
  trace_summaries: buildTimeseriesQuery,
};

/** A chart's statement as the repository sends it: its builder's, with the markers swapped. */
function statementOf(input: TimeseriesQueryInput): string {
  const table = pickAnalyticsTable(input, { holdsRemovedTraces: true });
  const build = BUILDERS[table];
  if (build === undefined) throw new Error(`no builder for ${table}`);
  return keepingArchivedTraces(build(input).sql);
}

const chart = (overrides: Partial<TimeseriesQueryInput>): TimeseriesQueryInput => ({
  projectId: "p",
  startDate: new Date("2026-11-02T00:00:00Z"),
  endDate: new Date("2026-11-03T00:00:00Z"),
  previousPeriodStartDate: new Date("2026-11-01T00:00:00Z"),
  spanAnalyticsFloor: null,
  series: costSeries,
  timeScale: 60,
  ...overrides,
});

describe("a chart of cost and token sums", () => {
  for (const groupBy of [undefined, ...analyticsChartGroupSchema.options]) {
    describe(`when it is grouped by ${groupBy ?? "nothing"}`, () => {
      for (const [filtering, overrides] of Object.entries(FILTERINGS)) {
        /** @scenario "A cost chart grouped by user still counts an archived trace's cost" */
        it(`keeps archived traces under ${filtering}, and the reader takes its statement`, () => {
          for (const timeScale of [60, "full"] as const) {
            for (const groupByKey of [undefined, "evaluator-1"]) {
              const input = chart({ groupBy, groupByKey, timeScale, ...overrides });
              const query = statementOf(input);

              expect(keepsArchivedTraces(input)).toBe(true);
              expect(query).not.toMatch(/\{\{tenantScope:(OccurredAt|StartTime|ScheduledAt)\}\}/);
              expect(() => expandStatement({ query, queryParams: {}, fence: FENCE })).not.toThrow();
            }
          }
        });
      }
    });
  }
});

describe("a chart of cost over time", () => {
  for (const timeScale of [1, 90, 1440, 4320, 20160, 100_000]) {
    /** @scenario "A cost chart grouped by user still counts an archived trace's cost" */
    it(`has its statement taken in buckets of ${timeScale} minutes`, () => {
      for (const overrides of [{}, { filters: byUser, negateFilters: true }]) {
        const input = chart({ groupBy: "metadata.user_id", timeScale, ...overrides });
        const query = statementOf(input);

        expect(() => expandStatement({ query, queryParams: {}, fence: FENCE })).not.toThrow();
      }
    });
  }
});

describe("a chart that lists, counts or names traces", () => {
  const others: Record<string, Partial<TimeseriesQueryInput>> = {
    "counts traces": { series: [{ metric: "metadata.trace_id", aggregation: "cardinality" }] },
    "counts traces beside a cost sum": {
      series: [cost, { metric: "metadata.trace_id", aggregation: "cardinality" }],
    },
    "averages cost": { series: [{ ...cost, aggregation: "avg" }] },
    "averages each user's cost": {
      series: [{ ...cost, pipeline: { field: "user_id", aggregation: "avg" } }],
    },
    "reads named traces": { series: [cost], traceIds: ["trace-1"] },
    "groups by a field no chart offers, which the legacy read takes as the trace id": {
      series: [cost],
      groupBy: "metadata.unknown",
    },
    "has no series": { series: [] },
  };
  for (const [what, overrides] of Object.entries(others)) {
    /** @scenario "A read that lists or names traces cannot keep archived traces" */
    it(`leaves archived traces out when it ${what}`, () => {
      expect(keepsArchivedTraces(chart(overrides))).toBe(false);
    });
  }

  /** @scenario "A read that lists or names traces cannot keep archived traces" */
  it("is refused the marker when it asks for it anyway", () => {
    const query = statementOf(chart({ series: [cost], groupBy: "metadata.unknown" }));

    expect(() => expandStatement({ query, queryParams: {}, fence: FENCE })).toThrow(
      expect.objectContaining({
        violation: { kind: "keep-archived-output", reason: "unlisted-name", name: "TraceId" },
      }),
    );
  });
});
