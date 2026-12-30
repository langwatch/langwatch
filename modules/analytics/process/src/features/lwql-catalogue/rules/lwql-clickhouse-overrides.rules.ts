/** Every ClickHouse domain override, merged into the single map the explicit catalog reads. */

import { LWQL_CLICKHOUSE_EVENT_TABLES } from "../../../rules/lwql-catalogue.rules.ts";
import { CODING_OVERRIDES } from "./lwql-coding-overrides.rules.ts";
import type { DatasetOverride } from "./lwql-dataset-derivation.rules.ts";
import { EXPERIMENTS_OVERRIDES } from "./lwql-experiments-overrides.rules.ts";
import { GATEWAY_OVERRIDES } from "./lwql-gateway-overrides.rules.ts";
import { GOVERNANCE_OVERRIDES } from "./lwql-governance-overrides.rules.ts";
import { LEGACY_OVERRIDES } from "./lwql-legacy-overrides.rules.ts";
import { METRICS_OVERRIDES } from "./lwql-metrics-overrides.rules.ts";
import { OBSERVABILITY_OVERRIDES } from "./lwql-observability-overrides.rules.ts";

export const AUDIT_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  suite_runs: {
    description: "Test suite execution results with completion and pass counts",
    grain: "one row per (ScenarioSetId, BatchRunId)",
    timeColumn: "StartedAt",
    dedup: {
      // Keyed (the default): an event folded before Started stores the fold's clock, and Started
      // then moves StartedAt earlier (suite-run-state.projection.ts, handleSuiteRunStarted).
      versionColumn: "UpdatedAt",
    },
  },
  ...LWQL_CLICKHOUSE_EVENT_TABLES.overrides,
};

/** Overrides for the Langy in-product agent's own tables (#8085 / #8116 Part B, step 5). */

const LANGY_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  langy_messages: {
    description: "Langy conversation turns, one row per message.",
    grain: "one row per (TenantId, ConversationId, MessageId)",
    timeColumn: "CreatedAt",
    dedup: {
      // Keyed (the default): no module writes the table now, so no writer shows the time holds
      // (clickhouse-table-ownership.ts).
      versionColumn: "UpdatedAt",
    },
  },
  langy_analytics_events: {
    description: "Langy usage telemetry: tool calls, outcomes and durations.",
    grain: "one row per (TenantId, OccurredAt, EventId)",
    timeColumn: "OccurredAt",
    dedup: {
      versionColumn: "ProjectedAt",
      // Stable: OccurredAt is in the dedup key (clickhouse.langy-analytics-event.repository.ts,
      // toClickHouseRecord).
      floorKind: "stable",
    },
    columnUnits: {
      DurationMs: "ms",
    },
  },
};

export const CLICKHOUSE_OVERRIDES: Record<string, Partial<DatasetOverride>> = {
  ...OBSERVABILITY_OVERRIDES,
  ...LANGY_OVERRIDES,
  ...CODING_OVERRIDES,
  ...EXPERIMENTS_OVERRIDES,
  ...METRICS_OVERRIDES,
  ...GATEWAY_OVERRIDES,
  ...AUDIT_OVERRIDES,
  ...LEGACY_OVERRIDES,
  ...GOVERNANCE_OVERRIDES,
};
