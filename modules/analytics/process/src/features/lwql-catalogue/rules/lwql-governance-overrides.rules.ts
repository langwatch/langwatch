/**
 * Overrides for the governance/OCSF views (#8085 / #8116 Part B, user decision: visibility is
 * decided by the row policy, not by omission — see the coordinator scope addition dropping
 * `governance_*` from the materialised-view internals).
 */

import { type DatasetOverride, unflooredFollowUp } from "./lwql-dataset-derivation.rules.ts";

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
      historyExemption: unflooredFollowUp({ reason: "Day is in the dedup key" }),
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
      historyExemption: unflooredFollowUp({
        reason: "not analysed: Day stability across versions",
      }),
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
      historyExemption: unflooredFollowUp({ reason: "HourBucket is in the dedup key" }),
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
      versionColumn: "LastUpdatedAt",
      historyExemption: unflooredFollowUp({
        reason: "not analysed: EventTime stability across versions",
      }),
    },
  },
};
