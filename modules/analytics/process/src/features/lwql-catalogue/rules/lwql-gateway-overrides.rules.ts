/** Overrides for AI Gateway spend and budget tracking views. */

import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";

export const GATEWAY_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  gateway_spend: {
    description:
      "Individual API request spend and reconciliation details. Visibility is per reader: requests through another member's personal key are left out unless the reader holds virtualKeys:viewOtherPersonal at the organization. The PostgreSQL gateway views instead leave personal keys out for every reader.",
    grain: "one row per GatewayRequestId",
    timeColumn: "OccurredAt",
    // Latest-in-order: a stock widget reads it (analytics ADR-006).
    dedup: {
      versionColumn: "EventTimestamp",
      strategy: "latest-in-order",
      tieBreakColumns: ["Version"],
    },
  },
  gateway_budget_scope_totals: {
    description:
      "Per-scope budget totals, merged from the aggregating rollup: spend, token counts and request count per budget window. Visibility is per reader: totals of a budget the reader could not open, and other members' buckets of a GROUP budget, are left out unless the reader holds virtualKeys:viewOtherPersonal at the organization. A shared budget's total still sums every key charged to it. The PostgreSQL gateway views instead leave personal keys out for every reader.",
    // AggregatingMergeTree: each measure is an AggregateFunction(sum/count)
    // state finalised with sumMerge/countMerge under a GROUP BY the engine key.
    dedup: { aggregating: true },
    timeColumn: "PeriodStart",
  },
  gateway_budget_ledger_events: {
    description:
      "Budget ledger entries per request with token counts and spend. Visibility is per reader: entries through another member's personal key, on a budget the reader could not open, or in another member's bucket of a GROUP budget are left out unless the reader holds virtualKeys:viewOtherPersonal at the organization. The PostgreSQL gateway views instead leave personal keys out for every reader.",
    grain: "one row per (BudgetId, GatewayRequestId)",
    timeColumn: "OccurredAt",
    dedup: { versionColumn: "EventTimestamp" },
  },
  billable_events: {
    description: "Billing events for customer invoice generation",
    grain: "one row per DeduplicationKeyHash",
    timeColumn: "EventTimestamp",
    dedup: { versionColumn: "UpdatedAt" },
  },
};
