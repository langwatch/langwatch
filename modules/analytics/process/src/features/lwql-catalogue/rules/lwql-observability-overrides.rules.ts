/**
 * Overrides for `log_records`, the canonical OTel log/event table (#8085 / #8116 Part B, step 5).
 */

import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";

export const OBSERVABILITY_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  log_records: {
    description:
      "Canonical OpenTelemetry log records: requests, responses and " +
      "provider events, correlated to their trace and span.",
    grain: "one row per (TenantId, TraceId, TimeUnixMs, RecordId)",
    timeColumn: "TimeUnixMs",
    joinKeys: ["TraceId", "SpanId"],
    dedup: {
      versionColumn: "DedupVersion",
      // Stable: TimeUnixMs is in the dedup key
      // (clickhouse.canonical-log-record-append.repository.ts, toLogRecordRow).
      floorKind: "stable",
    },
    descriptions: {
      TraceId: "Trace this log record correlates to.",
      SpanId: "Span this log record correlates to.",
      SessionId: "Provider-side session this log record belongs to.",
    },
    columnUnits: {
      TimeUnixMs: "ms",
    },
  },
  trace_labels: {
    description:
      "Labels the platform wrote on a trace, such as an automation's, beside the labels the SDK sent. " +
      "A row with Removed = 1 took the label off for its Source.",
    grain: "one row per (TenantId, TraceId, Label, Source), latest version only",
    timeColumn: "UpdatedAt",
    joinKeys: ["TraceId"],
    dedup: {
      versionColumn: "UpdatedAt",
      // Stable: the time column is the version, stamped at each write, so it never falls from
      // one version to the next (trace-label.service.ts, setTraceLabels); the table is
      // partitioned on it (migration 00145), so a bounded read prunes the older months.
      floorKind: "stable",
    },
    descriptions: {
      TraceId: "Trace the label is on.",
      Label: "The label text.",
      Source: "Who wrote the label, such as the id of the automation that added it.",
      Removed: "1 when the source took the label off.",
      UpdatedAt: "When this version of the label was written.",
    },
  },
  log_usage_estimates: {
    description: "Per-tenant log ingestion usage estimates.",
    timeColumn: "AcceptedAt",
    dedup: {
      // Keyed (the default): DedupVersion is MAX - AcceptedAt, so the winner holds the earliest
      // AcceptedAt (clickhouse.canonical-log-record-append.repository.ts, toUsageEstimateRow).
      versionColumn: "DedupVersion",
    },
  },
};
