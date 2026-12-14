/** Overrides for metrics-related views. */

import { type DatasetOverride, unflooredFollowUp } from "./lwql-dataset-derivation.rules.ts";

export const METRICS_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  metric_series: {
    description: "Metric series definitions from OpenTelemetry: name, unit, attributes, kind",
    grain: "one row per SeriesId",
    timeColumn: "LastSeenAt",
    dedup: {
      versionColumn: "LastSeenAt",
      historyExemption: unflooredFollowUp({ reason: "floor on LastSeenAt, the version column" }),
    },
  },
  metric_data_points: {
    description: "Individual metric data points with gauges, sums, histograms, and summaries",
    grain: "one row per (SeriesId, TimeUnixMs, PointId)",
    timeColumn: "TimeUnixMs",
    dedup: {
      versionColumn: "DedupVersion",
      historyExemption: unflooredFollowUp({ reason: "TimeUnixMs is in the dedup key" }),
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
      historyExemption: unflooredFollowUp({ reason: "BucketStart is in the dedup key" }),
    },
  },
  metric_usage_estimates: {
    description: "Per-tenant metric ingestion usage estimates",
    timeColumn: "AcceptedAt",
    dedup: {
      versionColumn: "DedupVersion",
      historyExemption: unflooredFollowUp({
        reason: "not analysed: AcceptedAt stability across versions",
      }),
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
      historyExemption: unflooredFollowUp({ reason: "floor on AsOf, the version column" }),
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
      historyExemption: unflooredFollowUp({ reason: "floor on OccurredAt, the version column" }),
    },
  },
  simulation_run_metrics_rollup: {
    description:
      "Per-trace simulation cost and latency, merged from the aggregating rollup: total cost and per-role cost and latency maps.",
    // AggregatingMergeTree: each measure is an AggregateFunction state the
    // builder finalises with its merge combinator (argMaxMerge, maxMerge) under
    // a GROUP BY the engine key.
    dedup: { aggregating: true },
    // The source partitions by PartitionMonth (a plain YYYYMM anchor), not by
    // OccurredAt — OccurredAt is the merged AggregateFunction state exposed
    // for reading, but it prunes nothing. PartitionMonth is the column a
    // caller filters on to skip partitions.
    timeColumn: "PartitionMonth",
  },
};
