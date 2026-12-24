/** Overrides for AI Gateway spend and budget tracking views. */

import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";

export const GATEWAY_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  gateway_spend: {
    description: "Individual API request spend and reconciliation details",
    grain: "one row per GatewayRequestId",
    timeColumn: "OccurredAt",
    // Latest-in-order: a stock widget reads it (analytics ADR-006).
    dedup: {
      // Keyed (the default): an outcome folded before Admitted sets OccurredAt, and Admitted then
      // moves it earlier (gateway-spend.projection.ts, handleGatewaySpendAdmitted).
      versionColumn: "EventTimestamp",
      strategy: "latest-in-order",
      tieBreakColumns: ["Version"],
    },
  },
  gateway_budget_scope_totals: {
    description:
      "Per-scope budget totals, merged from the aggregating rollup: spend, token counts and request count per budget window.",
    // AggregatingMergeTree: each measure is an AggregateFunction(sum/count)
    // state finalised with sumMerge/countMerge under a GROUP BY the engine key.
    dedup: { aggregating: true },
    timeColumn: "PeriodStart",
  },
  gateway_budget_ledger_events: {
    description: "Budget ledger entries per request with token counts and spend",
    grain: "one row per (BudgetId, GatewayRequestId)",
    timeColumn: "OccurredAt",
    dedup: {
      versionColumn: "EventTimestamp",
      // Stable: a debit is written once per request, and a pulled row hashes its period start into
      // its key (clickhouse.gateway-budget.repository.ts, insertDebit, insertPulledUsageRows).
      floorKind: "stable",
    },
  },
  billable_events: {
    description: "Billing events for customer invoice generation",
    grain: "one row per DeduplicationKeyHash",
    timeColumn: "EventTimestamp",
    dedup: {
      // Keyed (the default): distinct events can share a dedup key and land out of order, each with
      // its own createdAt (billable-events-meter.projection.ts, build().map).
      versionColumn: "UpdatedAt",
    },
  },
};
