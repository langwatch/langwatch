import type { RetentionCategory } from "./data-retention.ts";

/**
 * `event_log` mixes rows with different retention needs — a trace event next
 * to a durable identity record that must never expire — so classification is
 * per-row by aggregate type, falling back to event-type prefix, never table-wide.
 */
export type EventLogRetentionClass = RetentionCategory | "indefinite";

/**
 * Security event-type prefixes that must remain durable even if an old or
 * malformed row carries an unexpected aggregate type — the safety net behind
 * normal aggregate classification for identity and authorisation history.
 */
export const INDEFINITE_EVENT_TYPE_PREFIXES = ["lw.identity.", "lw.authz."] as const;

/**
 * Never-expiring events on an aggregate that otherwise expires: security facts, configuration
 * and once-only milestones, beside the per-trace or per-run rows that age out (Alex, 2026-10-09).
 */
export const INDEFINITE_EVENT_TYPES = [
  "lw.governance.vk_lifecycle",
  "lw.automation.report_schedule.configured",
  "lw.automation.report_schedule.paused",
  "lw.automation.report_schedule.resumed",
  "lw.insight.daily_schedule.configured",
  "lw.insight.daily_schedule.turned_off",
  "lw.trace.first_trace_recorded",
  "lw.trace.project_traced",
  "lw.evaluation.ran",
  "lw.obs.ingestion_pull.configured",
  "lw.obs.ingestion_pull.disabled",
  "lw.experiment.trace_rows_erased",
  "lw.experiment.trace_rows_erase_failed",
  "lw.evaluation.trace_rows_erased",
  "lw.evaluation.trace_rows_erase_failed",
  "lw.coding_agent.trace_rows_erased",
  "lw.coding_agent.trace_rows_erase_failed",
  "lw.scenario.trace_rows_erased",
  "lw.scenario.trace_rows_erase_failed",
] as const;

/**
 * Every aggregate type this deployment's event-sourcing runtime registers, assigned its class.
 * Only customer telemetry expires (Alex, 2026-10-09); an unlisted aggregate is kept forever, and
 * the worker's installation test refuses one missing here, so telemetry must opt in.
 */
export const RETENTION_CLASS_BY_AGGREGATE_TYPE: Record<string, EventLogRetentionClass> = {
  // Customer telemetry: span, log and metric content, LLM inputs and outputs, judged results.
  trace: "traces",
  log: "traces",
  metric: "traces",
  coding_agent_session: "traces",
  // The sessions an erasure found, for its retries; its erased and failed facts never expire.
  coding_agent_trace_erasure: "traces",
  evaluation: "traces",
  trace_collector_evaluation: "traces",
  langy_conversation: "traces",
  insight: "traces",
  insight_daily_schedule: "traces",
  topic_clustering: "traces",
  gateway_request: "traces",
  trigger: "traces",
  trace_project_milestone: "traces",
  coding_agent_project_milestone: "traces",
  evaluation_lifecycle: "traces",
  instant_eval_run: "traces",
  pulled_usage: "traces",
  webhook_spend_delivery: "traces",
  ingestion_pull: "traces",
  // Digest's weekly facts from spans, evaluations, scenario runs and coding-agent sessions.
  digest_week: "traces",
  // The send claim lives in the DigestSend row; the event only needs to outlive its week.
  digest_send: "traces",
  experiment_run: "experiments",
  // Edit and save nudges for a dataset's history; the versions themselves live in Postgres.
  dataset_history: "experiments",
  // The runs an erasure found, for its retries; its erased and failed facts never expire.
  experiment_trace_erasure: "experiments",
  simulation_run: "scenarios",
  simulation_set: "scenarios",
  suite_run: "scenarios",
  // The runs an erasure found, for its retries; its erased and failed facts never expire.
  scenario_trace_erasure: "scenarios",
  // Everything else: lifecycle, configuration, billing, authz, identity, governance, meters.
  agent: "indefinite",
  agent_stop: "indefinite",
  annotation: "indefinite",
  authz_aggregate_read: "indefinite",
  authz_grant: "indefinite",
  authz_member_offboarded: "indefinite",
  // The erasure record outlives what it erased, and a removal marker outlives its trace (ADR-217).
  trace_erasure: "indefinite",
  trace_removal: "indefinite",
  // Each owner's "rows erased" facts: the erasure's audit trail, ids only (ADR-217).
  analytics_trace_erasure: "indefinite",
  instant_eval_trace_erasure: "indefinite",
  log_trace_erasure: "indefinite",
  governance_trace_erasure: "indefinite",
  automation_trace_erasure: "indefinite",
  gateway_trace_erasure: "indefinite",
  webhook_trace_erasure: "indefinite",
  billing_lifecycle: "indefinite",
  billing_report: "indefinite",
  coding_assistant_billing: "indefinite",
  connected_billing: "indefinite",
  credit_auto_top_up: "indefinite",
  data_retention_project: "indefinite",
  dataset: "indefinite",
  data_retention_drift: "indefinite",
  data_retention_extension: "indefinite",
  data_retention_storage: "indefinite",
  entitlement_organization: "indefinite",
  evaluation_provider_usage: "indefinite",
  evaluator: "indefinite",
  experiment_lifecycle: "indefinite",
  gateway_connect_managed_key: "indefinite",
  github_installation: "indefinite",
  global: "indefinite",
  governance_ingestion_source: "indefinite",
  governance_subject: "indefinite",
  guided_onboarding: "indefinite",
  instant_eval_judge_own_model_usage: "indefinite",
  instant_eval_judge_spend: "indefinite",
  join_request: "indefinite",
  langy_guided_onboarding: "indefinite",
  licensing_customer: "indefinite",
  model_provider_platform_usage: "indefinite",
  monitor: "indefinite",
  nurturing_project_usage_view: "indefinite",
  nurturing_signal: "indefinite",
  organization: "indefinite",
  organization_audit: "indefinite",
  organization_inbox_claim: "indefinite",
  organization_seat_limit: "indefinite",
  organization_seat_peak: "indefinite",
  organization_two_step_requirement: "indefinite",
  pii_redaction_spend: "indefinite",
  platform_operator_seed: "indefinite",
  project: "indefinite",
  projection_replay: "indefinite",
  prompt: "indefinite",
  saas_usage_report: "indefinite",
  scenario: "indefinite",
  scim_directory_move: "indefinite",
  scim_member: "indefinite",
  scim_membership: "indefinite",
  scim_sso_connection_view: "indefinite",
  scim_sync: "indefinite",
  // Sign-up cards (ADR-228): each event expires 90 days after it was written (its pipeline's days).
  signup_card: "traces",
  // Sign-up screening verdicts (ADR-223): ids and enums only; the address lives in Postgres.
  signup_screening: "indefinite",
  sso_connection: "indefinite",
  sso_sign_in_provider: "indefinite",
  staff_access_request: "indefinite",
  stripe_event: "indefinite",
  system_migration_pass: "indefinite",
  user: "indefinite",
  user_account: "indefinite",
  user_identity: "indefinite",
  workflow: "indefinite",
  workflow_provider_usage: "indefinite",
};

/**
 * Aggregate types whose events live a period their own pipeline states, whatever the setting of
 * the project; a count compares them with no setting, and a repair never raises them.
 */
export const FIXED_RETENTION_DAYS_BY_AGGREGATE_TYPE = {
  // A send belongs to an organization, which has no setting, and only outlives its week.
  digest_send: 49,
  // A card, its tombstone and its events (ADR-228).
  signup_card: 90,
} as const satisfies Readonly<Record<string, number>>;

/**
 * Classifies one `event_log` row for retention, checked in order: event-type prefix, the
 * never-expiring event types, then the aggregate map. An unlisted aggregate is `"indefinite"`.
 */
export function classifyEventLogRowRetention(row: {
  AggregateType: string;
  EventType: string;
}): EventLogRetentionClass {
  if (INDEFINITE_EVENT_TYPE_PREFIXES.some((prefix) => row.EventType.startsWith(prefix))) {
    return "indefinite";
  }

  if (INDEFINITE_EVENT_TYPES.some((eventType) => row.EventType === eventType)) {
    return "indefinite";
  }

  return Object.hasOwn(RETENTION_CLASS_BY_AGGREGATE_TYPE, row.AggregateType)
    ? RETENTION_CLASS_BY_AGGREGATE_TYPE[row.AggregateType]!
    : "indefinite";
}
