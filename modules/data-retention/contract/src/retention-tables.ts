import { EVENT_TABLES } from "@langwatch/eventing/tables";

import type { RetentionCategory } from "./data-retention.ts";

/** Eventing's event log, keyed from its own table list (ET-2): retained with the traces. */
const EVENT_LOG = EVENT_TABLES[0].table;

export const RETENTION_TABLE_CATEGORY_MAP = {
  [EVENT_LOG]: "traces",
  stored_spans: "traces",
  span_analytics: "traces",
  stored_log_records: "traces",
  log_records: "traces",
  metric_data_points: "traces",
  metric_series: "traces",
  metric_time_rollups: "traces",
  trace_summaries: "traces",
  trace_analytics: "traces",
  trace_analytics_rollup: "traces",
  trace_evaluation_analytics: "traces",
  trace_labels: "traces",
  evaluation_runs: "traces",
  evaluation_analytics: "traces",
  evaluation_analytics_rollup: "traces",
  eval_results: "traces",
  eval_results_by_question: "traces",
  langy_analytics_events: "traces",
  dspy_steps: "traces",
  coding_agent_sessions: "traces",
  coding_agent_trace_sessions: "traces",
  coding_agent_session_events: "traces",
  coding_agent_session_declarations: "traces",
  session_metric_series: "traces",
  automation_audit: "traces",
  // Written by no code any more; its old rows still expire on their own days.
  stored_metric_records: "traces",
  simulation_runs: "scenarios",
  suite_runs: "scenarios",
  experiment_runs: "experiments",
  experiment_run_items: "experiments",
} as const satisfies Record<string, RetentionCategory>;

/**
 * Durable authentication and authorization state is not customer telemetry.
 * These names cover the PostgreSQL projections/row-truth today and reserve
 * their ClickHouse-style spellings against accidental future TTL enrollment.
 */
export const SECURITY_RETENTION_EXEMPT_TABLES = [
  "identity_projection_cursor",
  "identifier",
  "identifier_reservation",
  "sso_connection",
  "join_request",
  "scim_sync_state",
  "scim_external_id",
  "scim_token",
  "authz_projection_cursor",
  "role_binding",
  "grant",
  "grant_usage",
  "role",
  "account",
  "account_credential",
  "passkey",
  "two_factor",
  "mfa_enrollment",
  "organization_user",
  "team_user",
  "group",
  "group_membership",
  "custom_role",
] as const;

const securityRetentionExemptTables = new Set<string>(SECURITY_RETENTION_EXEMPT_TABLES);

for (const table of Object.keys(RETENTION_TABLE_CATEGORY_MAP)) {
  if (securityRetentionExemptTables.has(table)) {
    throw new Error(
      `${table} is durable security state and cannot be enrolled in tenant retention`,
    );
  }
}

export type RetentionManagedTable = keyof typeof RETENTION_TABLE_CATEGORY_MAP;

export const RETENTION_MANAGED_TABLES = Object.keys(
  RETENTION_TABLE_CATEGORY_MAP,
) as RetentionManagedTable[];

/**
 * Tables with indefinite default retention (0 days); must not be moved into
 * RETENTION_TABLE_CATEGORY_MAP as it would change their TTL behavior.
 */
export const INDEFINITE_DEFAULT_RETENTION_TABLES = [
  "governance_cost_rollup_1d",
  "governance_cost_rollup_charges",
  "governance_cost_rollup_restatement_index",
  // Instant Eval judgements carry no customer content, and a run's row explains them.
  "instant_eval_judgments",
  "instant_eval_runs",
] as const;

export type IndefiniteDefaultRetentionTable = (typeof INDEFINITE_DEFAULT_RETENTION_TABLES)[number];

/**
 * Managed tables the TTL reconciler leaves alone: their own migration writes the delete rule, with
 * no cold storage; `stored_metric_records` has one only where an earlier release wrote it.
 */
export const RETENTION_TABLES_OUTSIDE_RECONCILER = [
  "coding_agent_sessions",
  "coding_agent_trace_sessions",
  "coding_agent_session_events",
  "coding_agent_session_declarations",
  "session_metric_series",
  "automation_audit",
  "stored_metric_records",
] as const satisfies readonly RetentionManagedTable[];

const outsideReconciler = new Set<string>(RETENTION_TABLES_OUTSIDE_RECONCILER);

/** Every table the TTL reconciler manages, the indefinite-default ones too. */
export const RETENTION_TTL_MANAGED_TABLES: readonly string[] = [
  ...RETENTION_MANAGED_TABLES.filter((table) => !outsideReconciler.has(table)),
  ...INDEFINITE_DEFAULT_RETENTION_TABLES,
];

/** Retained by category, but not counted in the storage a project is shown. */
const SHADOW_METER_TABLES = new Set<RetentionManagedTable>([
  "automation_audit",
  "stored_metric_records",
  "metric_data_points",
  "metric_series",
  "metric_time_rollups",
]);

const TABLES_WITHOUT_SIZE_COLUMN = new Set<RetentionManagedTable>([
  "span_analytics",
  "trace_analytics",
  "trace_analytics_rollup",
  "trace_evaluation_analytics",
  "trace_labels",
  "evaluation_analytics",
  "evaluation_analytics_rollup",
  "eval_results",
  "eval_results_by_question",
  "coding_agent_sessions",
  "coding_agent_trace_sessions",
  "coding_agent_session_events",
  "coding_agent_session_declarations",
  "session_metric_series",
]);

export const PRODUCTION_STORAGE_METER_TABLES = RETENTION_MANAGED_TABLES.filter(
  (table) => !SHADOW_METER_TABLES.has(table) && !TABLES_WITHOUT_SIZE_COLUMN.has(table),
);
