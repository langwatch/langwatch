/**
 * Overrides for the governance/OCSF views (#8085 / #8116 Part B, user decision: visibility is
 * decided by the row policy, not by omission — see the coordinator scope addition dropping
 * `governance_*` from the materialised-view internals).
 */

import { LWQL_HISTORY_DEBT_ISSUE } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";

export const GOVERNANCE_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  governance_cost_rollup_1d: {
    description:
      "Daily cost rollups per tenant, provider and model, keyed by the org's " +
      "internal_governance project; visible only to a caller whose project " +
      "set includes it.",
    grain:
      "one row per (TenantId, Day, CostSource, IngestionSourceId, Provider, Model, AgentId, CurrencyCode, RawActorId)",
    timeColumn: "Day",
    dedup: {
      versionColumn: "EventTimestamp",
      // Stable: Day is in the dedup key (clickhouse.governance-cost-rollup.repository.ts, upsert).
      floorKind: "stable",
    },
  },
  governance_cost_rollup_restatement_index: {
    description:
      "Index of cost-rollup restatements, keyed by the org's " +
      "internal_governance project; visible only to a caller whose project " +
      "set includes it.",
    grain: "one row per (TenantId, RestatementKey)",
    dedup: {
      versionColumn: "EventTimestamp",
      // Stable: written once per key, whose hash holds the period start
      // (clickhouse.governance-cost-rollup.repository.ts, recordRestatementKeys).
      floorKind: "stable",
      historyExemption: {
        kind: "debt",
        reason:
          "ordered by restatement key and unpartitioned: a bound on Day prunes no granule, so " +
          "the floor bounds the dedup's memory only",
        issue: LWQL_HISTORY_DEBT_ISSUE,
        waives: "rowsRead",
      },
    },
  },
  governance_kpis: {
    description:
      "Hourly spend and token KPIs per source, keyed by the org's " +
      "internal_governance project; visible only to a caller whose project " +
      "set includes it.",
    grain: "one row per (TenantId, SourceId, HourBucket, TraceId)",
    timeColumn: "HourBucket",
    dedup: {
      versionColumn: "LastEventOccurredAt",
      // Stable: HourBucket is in the dedup key (clickhouse.anomaly-spend.repository.ts,
      // insertContributions).
      floorKind: "stable",
    },
  },
  governance_ocsf_events: {
    description:
      "Raw OCSF-shaped security events, keyed by the org's " +
      "internal_governance project; visible only to a caller whose project " +
      "set includes it.",
    grain: "one row per (TenantId, EventId)",
    timeColumn: "EventTime",
    dedup: {
      // Keyed (the default): a trace's row takes the summary's occurredAt, a running minimum
      // (governance-trace-facts.service.ts, ocsfEvent; span-timing-fold.ts).
      versionColumn: "LastUpdatedAt",
    },
  },
};
