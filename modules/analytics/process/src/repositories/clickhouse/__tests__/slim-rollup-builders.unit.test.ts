/**
 * Unit tests for the slim + rollup SQL builders (ADR-034 Phase 3). Asserts
 * SQL shape per destination — table, tenant/partition predicates, and no
 * `*Merge` (the rollup uses `SimpleAggregateFunction(sum, …)`).
 */

import { describe, expect, it } from "vitest";

import { TRACE_ANALYTICS_HAS_SIGNAL_SQL } from "../../../rules/trace-signal.rules.ts";
import { buildEvalSlimTimeseriesQuery } from "../clickhouse.eval-slim-timeseries-query.mapper.ts";
import { buildRollupTimeseriesQuery } from "../clickhouse.rollup-timeseries-query.mapper.ts";
import { buildSlimTimeseriesQuery } from "../clickhouse.slim-timeseries-query.mapper.ts";

const baseDates = {
  startDate: new Date("2026-06-15T00:00:00.000Z"),
  endDate: new Date("2026-06-16T00:00:00.000Z"),
  previousPeriodStartDate: new Date("2026-06-14T00:00:00.000Z"),
};

describe("buildRollupTimeseriesQuery", () => {
  const { sql, params } = buildRollupTimeseriesQuery({
    projectId: "tenant-rollup",
    ...baseDates,
    series: [{ metric: "performance.total_cost", aggregation: "sum" }],
    timeScale: 60,
  });

  it("emits FROM trace_analytics_rollup", () => {
    expect(sql).toContain("FROM trace_analytics_rollup");
  });

  it("leads with the proof's fence on BucketStart", () => {
    expect(sql).toMatch(/WHERE\s+\{\{tenantScope:BucketStart\}\}/);
  });

  it("filters on the partition column BucketStart for partition pruning", () => {
    expect(sql).toContain("BucketStart >= {currentStart:DateTime64(3)}");
    expect(sql).toContain("BucketStart >= {previousStart:DateTime64(3)}");
  });

  it("uses sum(CostSum) without any *Merge combinator", () => {
    expect(sql).toContain("sum(ra.CostSum)");
    expect(sql).not.toMatch(/sumMerge|avgMerge|countMerge|quantileMerge/);
  });

  it("groups by period + date only — the rollup is an ungrouped fast-path", () => {
    expect(sql).toMatch(/GROUP BY\s+period,\s*date\s*$/m);
    expect(sql).not.toContain("group_key");
  });

  it("names no tenant of its own, leaving the fence to pick them", () => {
    expect(params).not.toHaveProperty("tenantId");
    expect(sql).not.toMatch(/TenantId\s*=/);
  });

  describe("when the series is an ungrouped avg on completion_time", () => {
    it("divides the duration sum by the TraceCount denominator", () => {
      const { sql: avgSql } = buildRollupTimeseriesQuery({
        projectId: "tenant-rollup",
        ...baseDates,
        series: [{ metric: "performance.completion_time", aggregation: "avg" }],
        timeScale: 60,
      });
      expect(avgSql).toContain("sum(ra.DurationSum) / nullIf(sum(ra.TraceCount), 0)");
    });
  });

  describe("when a shape the router excludes reaches the builder", () => {
    it("throws on avg of a nullable metric instead of returning wrong numbers", () => {
      expect(() =>
        buildRollupTimeseriesQuery({
          projectId: "tenant-rollup",
          ...baseDates,
          series: [{ metric: "performance.total_cost", aggregation: "avg" }],
          timeScale: 60,
        }),
      ).toThrow(/avg\(performance\.total_cost\)/);
    });

    it("throws on any group-by — per-span attribution and root-only Duration/TraceCount diverge from legacy", () => {
      for (const groupBy of ["metadata.model", "metadata.span_type", "topics.topics"]) {
        expect(() =>
          buildRollupTimeseriesQuery({
            projectId: "tenant-rollup",
            ...baseDates,
            series: [{ metric: "performance.completion_time", aggregation: "avg" }],
            groupBy,
            timeScale: 60,
          }),
        ).toThrow(/cannot group by/);
      }
    });

    it("throws on min/max — min/max of per-part sums is merge-state-dependent", () => {
      for (const aggregation of ["min", "max"] as const) {
        expect(() =>
          buildRollupTimeseriesQuery({
            projectId: "tenant-rollup",
            ...baseDates,
            series: [{ metric: "performance.total_cost", aggregation }],
            timeScale: 60,
          }),
        ).toThrow(/cannot serve aggregation/);
      }
    });
  });

  it("uses toStartOfInterval on BucketStart for hourly buckets", () => {
    expect(sql).toMatch(/toStartOfInterval\(ra\.BucketStart,\s*INTERVAL\s*1\s*HOUR/);
  });
});

describe("buildSlimTimeseriesQuery", () => {
  const { sql, params } = buildSlimTimeseriesQuery({
    projectId: "tenant-slim",
    ...baseDates,
    series: [
      { metric: "performance.completion_time", aggregation: "p95" },
      { metric: "performance.total_cost", aggregation: "sum" },
    ],
    groupBy: "topics.topics",
    timeScale: 1440,
    filters: { "metadata.user_id": ["alice"] },
  });

  /** @scenario Dashboard panels dedup traces with a collapse that can spill to disk */
  it("dedups trace_analytics to the latest version with the spillable argMax collapse", () => {
    expect(sql).toContain("FROM trace_analytics AS ta");
    expect(sql).toContain("argMax(__latest_row, __version)");
    expect(sql).toMatch(/GROUP BY\s+TenantId,\s*TraceId/);
    expect(sql).not.toContain("(TenantId, TraceId, UpdatedAt) IN (");
  });

  it("carries only the columns the query reads, never the Attributes map", () => {
    const latestRow = sql.match(/tuple\(([\s\S]+?)\) AS __latest_row/)?.[1];
    expect(latestRow).toContain("ta.OccurredAt");
    expect(latestRow).toContain("ta.TotalDurationMs");
    expect(latestRow).not.toMatch(/(?<!\[')ta\.Attributes(?!\[)/);
    expect(sql).not.toMatch(/SELECT\s+\*/);
  });

  it("fences the dedup on OccurredAt and the outer read on the tenant set alone", () => {
    expect(sql.match(/\{\{tenantScope:OccurredAt\}\}/g)).toHaveLength(1);
    expect(sql).toMatch(/WHERE \{\{tenantSet\}\}\s+AND \(/);
    expect(sql).toContain("tupleElement(__latest, 1) AS LatestOccurredAt");
    expect(sql).toContain("ta.LatestOccurredAt >= {currentStart:DateTime64(3)}");
    expect(sql).not.toMatch(/TenantId\s*=/);
  });

  /**
   * The fold's store writes a row for every state it is handed, including one
   * whose only signal is a topic or an annotation, because that is what makes
   * an absent row proof the trace was never committed. Every row on this table
   * counts as A TRACE to the aggregates below, so this predicate is the only
   * thing standing between the always-write row and the product's numbers.
   */
  /** @scenario absence is authoritative because nothing is ever gated out */
  it("keeps dimension-only rows out via the has-signal predicate", () => {
    expect(sql).toContain(TRACE_ANALYTICS_HAS_SIGNAL_SQL);
  });

  /** @scenario Analytics' trace_analytics reader applies the has-signal predicate analytics owns */
  it("applies analytics' predicate with every door the fold's signal test opens", () => {
    expect(sql).toContain(TRACE_ANALYTICS_HAS_SIGNAL_SQL);
    expect(TRACE_ANALYTICS_HAS_SIGNAL_SQL).toContain("SpanCount > 0");
    expect(TRACE_ANALYTICS_HAS_SIGNAL_SQL).toContain("EarliestSpanStartMs > 0");
    expect(TRACE_ANALYTICS_HAS_SIGNAL_SQL).toContain(
      "Attributes['langwatch.reserved.log_record_count'] NOT IN ('', '0')",
    );
    expect(TRACE_ANALYTICS_HAS_SIGNAL_SQL).toContain("Version < '2026-07-27'");
  });

  it("filters on the partition column OccurredAt for partition pruning", () => {
    expect(sql).toContain("OccurredAt >= {currentStart:DateTime64(3)}");
    expect(sql).toContain("OccurredAt >= {previousStart:DateTime64(3)}");
  });

  /** @scenario Dashboard percentiles use a bounded-memory estimator */
  it("uses quantileTDigest for percentile aggregations on slim", () => {
    expect(sql).toContain("quantileTDigest(0.95)(ta.TotalDurationMs)");
    expect(sql).not.toContain("quantileExact");
  });

  describe("when the query leaves out trace origins", () => {
    /** @scenario Leaving out an origin keeps the rest of the count intact */
    it("adds a NOT IN on the origin column after the filters", () => {
      const { sql, params } = buildSlimTimeseriesQuery({
        projectId: "tenant-slim",
        ...baseDates,
        series: [{ metric: "performance.total_cost", aggregation: "sum" }],
        timeScale: "full",
        filters: { "metadata.user_id": ["alice"] },
        excludeOrigins: ["langy"],
      });

      expect(sql).toContain("ta.Origin NOT IN ({slim_excludeOrigins:Array(String)})");
      expect(params.slim_excludeOrigins).toEqual(["langy"]);
      expect(sql.indexOf("ta.UserId IN")).toBeLessThan(sql.indexOf("ta.Origin NOT IN"));
    });

    it("adds nothing when the exclusion is empty", () => {
      const { sql } = buildSlimTimeseriesQuery({
        projectId: "tenant-slim",
        ...baseDates,
        series: [{ metric: "performance.total_cost", aggregation: "sum" }],
        timeScale: "full",
        excludeOrigins: [],
      });

      expect(sql).not.toContain("ta.Origin NOT IN");
    });
  });

  describe("when grouped by metadata.model", () => {
    // Model group-bys need per-SPAN attribution (the legacy builder's
    // span-model partition join) so buckets sum exactly to the ungrouped
    // totals. Slim has no span data: the router must never send model
    // group-bys here, and the builder throws as the backstop.
    it("throws: the router should have routed model group-bys to trace_summaries", () => {
      expect(() =>
        buildSlimTimeseriesQuery({
          projectId: "tenant-slim",
          ...baseDates,
          series: [{ metric: "performance.total_cost", aggregation: "sum" }],
          groupBy: "metadata.model",
          timeScale: 1440,
        }),
      ).toThrow(/cannot group by "metadata\.model"/);
    });

    it("still emits HAVING for group-bys legacy filters, e.g. topics", () => {
      expect(sql).toContain("HAVING group_key != ''");
    });
  });

  it("uses sum(ta.TotalCost) for additive aggregations on slim", () => {
    expect(sql).toContain("sum(ta.TotalCost)");
  });

  it("reads the slim typed UserId column (not Attributes[…]) for the user filter", () => {
    expect(sql).toContain("ta.UserId IN (");
  });

  it("groups by topic via the typed TopicId column", () => {
    expect(sql).toContain("ta.TopicId");
  });

  it("passes the user-filter values through a parameter binding", () => {
    const userParam = Object.entries(params).find(
      ([k, v]) =>
        k.startsWith("slim_user_") && Array.isArray(v) && (v as string[]).includes("alice"),
    );
    expect(userParam).toBeDefined();
  });
});

describe("buildEvalSlimTimeseriesQuery percentiles", () => {
  describe("when serving a percentile of evaluation_score", () => {
    const { sql } = buildEvalSlimTimeseriesQuery({
      projectId: "tenant-eval-slim",
      ...baseDates,
      series: [{ metric: "evaluations.evaluation_score", aggregation: "p90" }],
      timeScale: 60,
    });

    /** @scenario Dashboard percentiles use a bounded-memory estimator */
    it("uses the bounded-memory t-digest estimator", () => {
      expect(sql).toContain("quantileTDigest(0.9)(");
      expect(sql).not.toContain("quantileExact");
    });
  });
});

describe("buildEvalSlimTimeseriesQuery verdict grouping", () => {
  describe("when every evaluator is grouped by verdict", () => {
    const { sql } = buildEvalSlimTimeseriesQuery({
      projectId: "tenant-eval-slim",
      ...baseDates,
      series: [{ metric: "evaluations.evaluation_runs", aggregation: "cardinality" }],
      groupBy: "evaluations.evaluation_passed",
      timeScale: 60,
    });

    /** @scenario "Grouping by verdict on the evaluation slim table keeps result states apart" */
    it("buckets errored, processing and skipped results before any verdict", () => {
      const verdict = /multiIf\([^\n]*\)/.exec(sql)?.[0] ?? "";
      expect(verdict).toContain("'error'");
      expect(verdict).toContain("'processing'");
      expect(verdict).toContain("'skipped'");
      expect(verdict.indexOf("'skipped'")).toBeLessThan(verdict.indexOf("'passed'"));
    });
  });
});
