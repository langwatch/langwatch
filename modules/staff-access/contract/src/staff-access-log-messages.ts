/**
 * The log messages the log functions count (ADR-202, amendment 2026-12-24). The log reader holds
 * the same ids and texts: a message is answered once both lists have it.
 * Spec: modules/staff-access/specs/staff-access-functions-logs.feature
 */

/** Values the log reader answers in place of a field it does not pass on. */
export const STAFF_ACCESS_LOG_UNSET = "unset";

export const STAFF_ACCESS_LOG_SERVICES = ["app", "worker", "gateway"] as const;
export type StaffAccessLogService = (typeof STAFF_ACCESS_LOG_SERVICES)[number];

export const STAFF_ACCESS_LOG_LEVELS = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
] as const;

/** One message our own code logs: its exact text, who writes it and what it can be grouped by. */
type LogMessage = Readonly<{
  /** The complete text, as the code writes it. */
  texts: readonly [string, ...string[]];
  services: readonly [StaffAccessLogService, ...StaffAccessLogService[]];
  /** The message's own fields: ids, names from our code and closed codes, never text. */
  fields: readonly string[];
  /** Its records name a project, so org.logs may answer it. */
  hasProject: boolean;
  /** What a count of it means. */
  meaning: string;
}>;

const NODE = ["app", "worker"] as const;
const DISPATCH = [
  "Failed to dispatch batch of events to fold projection queue",
  "State projection dispatch failed",
  "Failed to dispatch batch of events to map projection queue",
  "Event subscriber dispatch failed",
  "Failed to dispatch event to subscriber queue",
] as const;

export const STAFF_ACCESS_LOG_MESSAGES = {
  handoff_kept_for_redrive: {
    texts: DISPATCH,
    services: NODE,
    fields: ["reason", "projection", "subscriber"],
    hasProject: true,
    meaning:
      "a queue refused stored events, kept for re-drive: queue_drained (shutdown) or tenant_backlog_full",
  },
  handoff_dispatch_failed: {
    texts: DISPATCH,
    services: NODE,
    fields: ["projection", "subscriber"],
    hasProject: true,
    meaning: "stored events failed to reach a queue for any other reason",
  },
  handoff_missed_rebuilt: {
    texts: ["Rebuilt the aggregate for a missed hand-off"],
    services: NODE,
    fields: ["projection"],
    hasProject: true,
    meaning: "a projection found an event it never received and rebuilt the aggregate",
  },
  handoff_lanes_recorded: {
    texts: ["Lanes failed to stage; recorded in the hand-off outbox for re-drive"],
    services: NODE,
    fields: ["pipeline"],
    hasProject: true,
    meaning: "hand-offs of one append failed and were recorded to be sent again",
  },
  handoff_lanes_lost: {
    texts: [
      "Lanes failed to stage and the hand-off outbox could not record them; these reactions are lost",
    ],
    services: NODE,
    fields: ["pipeline"],
    hasProject: true,
    meaning: "hand-offs of one append failed and could not be recorded either",
  },
  handoff_commands_recorded: {
    texts: [
      "Command sends refused after the queue drain; recorded in the hand-off outbox for re-send",
    ],
    services: NODE,
    fields: ["pipeline", "command"],
    hasProject: false,
    meaning: "commands sent during a shutdown were recorded to be sent again",
  },
  handoff_commands_lost: {
    texts: [
      "Command sends refused after the queue drain could not be recorded for re-send; the send fails",
    ],
    services: NODE,
    fields: ["pipeline", "command"],
    hasProject: false,
    meaning: "commands sent during a shutdown failed for the caller",
  },
  fold_failed_after_store: {
    texts: [
      "Fold failed after its state was stored \u2014 the retry will re-apply events the store already holds",
    ],
    services: NODE,
    fields: ["projection", "stage"],
    hasProject: true,
    meaning: "a projection stored its state and then failed, so its events run again",
  },
  fold_history_incomplete: {
    texts: [
      "Re-fold history read stayed incomplete after retries; keeping the loaded state and applying the delivery on top",
    ],
    services: NODE,
    fields: ["projection"],
    hasProject: true,
    meaning: "a projection could not read all of an aggregate's events and kept its state",
  },
  queue_job_dead_lettered: {
    texts: ["Job dead-lettered after exhausted retries; its group drains on"],
    services: NODE,
    fields: ["queue"],
    hasProject: true,
    meaning: "a queued job used up its retries and was set aside",
  },
  queue_group_blocked: {
    texts: ["Group blocked after exhausted retries, job re-staged"],
    services: NODE,
    fields: ["queue"],
    hasProject: true,
    meaning: "a queue group stopped behind a job that used up its retries",
  },
  queue_group_quarantined: {
    texts: [
      "Group quarantined after a run of failures with no success; blocking it to protect the shared queue",
    ],
    services: NODE,
    fields: ["queue"],
    hasProject: true,
    meaning: "a queue group was stopped because every job in it kept failing",
  },
  queue_group_parked: {
    texts: ["Poison guard parked group into the blocked set"],
    services: NODE,
    fields: ["queue", "reason", "lastOwnerState"],
    hasProject: true,
    meaning: "a queue group was stopped because its jobs took workers down or were too large",
  },
  queue_tenant_at_soft_cap: {
    texts: ["Tenant started being parked at the in-flight soft cap"],
    services: NODE,
    fields: ["queue"],
    hasProject: true,
    meaning: "a project reached its share of the running jobs and started to wait",
  },
  queue_redis_out_of_memory: {
    texts: ["Job failed: Redis is out of memory and refuses writes, so queued work stalls"],
    services: NODE,
    fields: ["queue"],
    hasProject: false,
    meaning: "Redis refused a write for lack of memory",
  },
  upgrade_step_failed: {
    texts: ["background step failed"],
    services: NODE,
    fields: ["step", "module"],
    hasProject: false,
    meaning: "a background upgrade step failed for good",
  },
  upgrade_step_retried: {
    texts: ["background step failed; retrying after a backoff"],
    services: NODE,
    fields: ["step", "module"],
    hasProject: false,
    meaning: "a background upgrade step failed and will run again",
  },
  evaluation_failed: {
    texts: ["Evaluation execution failed"],
    services: NODE,
    fields: ["engine"],
    hasProject: true,
    meaning: "an evaluation ended in an error",
  },
  evaluation_retried: {
    texts: ["The evaluator could not answer; the evaluation is retried"],
    services: NODE,
    fields: ["engine"],
    hasProject: true,
    meaning: "an evaluator or its model did not answer and the evaluation runs again",
  },
  evaluation_stopped_by_budget: {
    texts: ["An online evaluation was stopped by its budget"],
    services: NODE,
    fields: [],
    hasProject: true,
    meaning: "an online evaluation reached its daily budget",
  },
  evaluation_queue_full: {
    texts: ["The online evaluation's micro-batch queue is full; the trace is not queued"],
    services: NODE,
    fields: [],
    hasProject: true,
    meaning: "a trace was not evaluated because the evaluation's queue was full",
  },
  gateway_guardrail_failed_open: {
    texts: ["guardrail_fail_open"],
    services: ["gateway"],
    fields: ["direction"],
    hasProject: false,
    meaning: "a guardrail did not answer and the request went on",
  },
  gateway_guardrail_failed_closed: {
    texts: ["guardrail_fail_closed"],
    services: ["gateway"],
    fields: ["direction"],
    hasProject: false,
    meaning: "a guardrail did not answer and the request was refused",
  },
  gateway_budget_check_failed: {
    texts: ["budget_precheck_error"],
    services: ["gateway"],
    fields: [],
    hasProject: false,
    meaning: "the budget check did not answer and the request went on",
  },
  gateway_auth_served_last_known: {
    texts: ["auth_cache_serve_last_known"],
    services: ["gateway"],
    fields: [],
    hasProject: false,
    meaning: "a virtual key was served from its last known state because the api did not answer",
  },
} as const satisfies Record<string, LogMessage>;

export type StaffAccessLogMessageId = keyof typeof STAFF_ACCESS_LOG_MESSAGES;

/** The registry read by id, with each entry as the general shape. */
export function staffAccessLogMessageOf(id: StaffAccessLogMessageId): LogMessage {
  return STAFF_ACCESS_LOG_MESSAGES[id];
}
