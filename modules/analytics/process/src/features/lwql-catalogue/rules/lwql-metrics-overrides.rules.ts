/** Overrides for metrics-related views. */

import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";

export const METRICS_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  metric_series: {
    description: "Metric series definitions from OpenTelemetry: name, unit, attributes, kind",
    grain: "one row per SeriesId",
    timeColumn: "LastSeenAt",
    dedup: {
      versionColumn: "LastSeenAt",
      // Stable: LastSeenAt is the version, so the survivor holds the highest
      // (clickhouse.metric-data-point.mapper.ts, metricSeriesRow).
      floorKind: "stable",
    },
  },
  metric_data_points: {
    description: "Individual metric data points with gauges, sums, histograms, and summaries",
    grain: "one row per (SeriesId, TimeUnixMs, PointId)",
    // The whole sort key, so no narrower grain pins in-tuple: FINAL collapses on this key and
    // version, and the twin's PREWHERE on TimeUnixMs, a key column, keeps or drops every version
    // of a key together (ADR-082, amendment 2026-12-15).
    grainColumns: ["TenantId", "SeriesId", "TimeUnixMs", "TimeUnixNano", "PointId"],
    timeColumn: "TimeUnixMs",
    dedup: {
      versionColumn: "DedupVersion",
      // Stable: TimeUnixMs is in the dedup key (clickhouse.metric-data-point.mapper.ts,
      // metricRawRow).
      floorKind: "stable",
    },
    columnUnits: {
      TimeUnixMs: "ms",
    },
  },
  metric_time_rollups: {
    description:
      "Time-bucketed rollups of a metric series: per-bucket min, max, sum, count and histogram buckets.",
    grain: "one row per (SeriesId, BucketStart)",
    timeColumn: "BucketStart",
    dedup: {
      versionColumn: "UpdatedAt",
      // Stable: BucketStart is in the dedup key (clickhouse.metric-data-point.mapper.ts,
      // metricRollupRow).
      floorKind: "stable",
    },
  },
  metric_usage_estimates: {
    description: "Per-tenant metric ingestion usage estimates",
    timeColumn: "AcceptedAt",
    dedup: {
      // Keyed (the default): DedupVersion is MAX - AcceptedAt, so the winner holds the earliest
      // AcceptedAt (clickhouse.metric-data-point.mapper.ts, metricUsageEstimateRow).
      versionColumn: "DedupVersion",
    },
  },
  session_metric_series: {
    description: "Per-session time-series metrics with aggregate statistics",
    grain: "one row per (SessionId, SeriesId)",
    timeColumn: "AsOf",
    // `ReplacingMergeTree(AsOf)`: the engine collapses on AsOf, so that is the
    // version — not the bookkeeping UpdatedAt.
    dedup: {
      versionColumn: "AsOf",
      // Stable: AsOf is the version, so the survivor holds the highest
      // (clickhouse.session-metric-series.repository.ts, ensure).
      floorKind: "stable",
    },
  },
  simulation_run_metrics: {
    description: "Cost and latency metrics per simulated trace",
    grain: "one row per (ScenarioRunId, TraceId)",
    timeColumn: "OccurredAt",
    // Latest-in-order: a stock widget reads it (analytics ADR-006).
    dedup: {
      versionColumn: "OccurredAt",
      strategy: "latest-in-order",
      // Stable: OccurredAt is the version, so the survivor holds the highest
      // (clickhouse.simulation-run-metrics.repository.ts, insertRows).
      floorKind: "stable",
    },
  },
  simulation_run_metrics_rollup: {
    description:
      "Per-trace simulation cost and latency, merged from the aggregating rollup: total cost and per-role cost and latency maps.",
    // AggregatingMergeTree: each measure is an AggregateFunction state the
    // builder finalises with its merge combinator (argMaxMerge, maxMerge) under
    // a GROUP BY the engine key. Its twin reads only the partitions from the
    // bound's month: a key's newest state sits in its newest partition.
    dedup: { aggregating: true, floorColumn: "PartitionMonth" },
    // The source partitions by PartitionMonth (a plain YYYYMM anchor), not by
    // OccurredAt — OccurredAt is the merged AggregateFunction state exposed
    // for reading, but it prunes nothing. PartitionMonth is the column a
    // caller filters on to skip partitions.
    timeColumn: "PartitionMonth",
  },
};
