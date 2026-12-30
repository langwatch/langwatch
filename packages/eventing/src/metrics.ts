import { performance } from "node:perf_hooks";

import {
  counter as facadeCounter,
  gauge as facadeGauge,
  histogram as facadeHistogram,
} from "@langwatch/observability/metrics";
import type { Attributes } from "@opentelemetry/api";

import type { HandoffLaneKind, HandoffRefusal } from "./services/handoff/failedHandoff.ts";

function attributesOf(labelNames: readonly string[], values: readonly string[]): Attributes {
  return Object.fromEntries(labelNames.map((label, index) => [label, values[index]]));
}

/** Recorded through the metrics facade, so OTLP push and the scrape door both carry it. */
function counter(name: string, description: string, labelNames: readonly string[]) {
  const handle = facadeCounter({ name, description });
  return {
    labels: (...values: string[]) => ({
      inc: (value = 1) => handle.inc(attributesOf(labelNames, values), value),
    }),
  };
}

/** Boundaries come from HISTOGRAM_BOUNDARIES; the facade refuses a name without one. */
function histogram({
  name,
  help,
  labelNames,
}: {
  name: string;
  help: string;
  labelNames: readonly string[];
}) {
  const handle = facadeHistogram({ name, description: help });
  return {
    labels: (...values: string[]) => ({
      observe: (value: number) => handle.observe(value, attributesOf(labelNames, values)),
    }),
  };
}

const projectionTotal = counter("es_projection_total", "Eventing projection executions", [
  "pipeline_name",
  "projection_kind",
  "projection_name",
  "status",
]);
const projectionDuration = histogram({
  name: "es_projection_duration_milliseconds",
  help: "Eventing projection execution duration",
  labelNames: ["pipeline_name", "projection_kind", "projection_name"],
});
const commandTotal = counter("es_command_total", "Eventing commands processed", [
  "pipeline_name",
  "command_type",
  "status",
]);
const commandDuration = histogram({
  name: "es_command_duration_milliseconds",
  help: "Eventing command duration",
  labelNames: ["pipeline_name", "command_type"],
});
const foldTotal = counter("es_fold_projection_total", "Eventing ClickHouse fold executions", [
  "pipeline_name",
  "projection_name",
  "status",
]);
const foldDuration = histogram({
  name: "es_fold_projection_duration_milliseconds",
  help: "Eventing ClickHouse fold duration",
  labelNames: ["pipeline_name", "projection_name"],
});
const mapTotal = counter("es_map_projection_total", "Eventing ClickHouse map executions", [
  "pipeline_name",
  "projection_name",
  "status",
]);
const mapDuration = histogram({
  name: "es_map_projection_duration_milliseconds",
  help: "Eventing ClickHouse map duration",
  labelNames: ["pipeline_name", "projection_name"],
});
const mapEnqueueTotal = counter(
  "es_map_projection_enqueue_total",
  "Eventing ClickHouse map routing outcomes",
  ["pipeline_name", "projection_name", "outcome"],
);
const projectionSubscriberTotal = counter(
  "es_projection_subscriber_total",
  "Eventing projection subscriber executions",
  ["pipeline_name", "subscriber_name", "status"],
);
const projectionSubscriberDuration = histogram({
  name: "es_projection_subscriber_duration_milliseconds",
  help: "Eventing projection subscriber duration",
  labelNames: ["pipeline_name", "subscriber_name"],
});
const projectionSubscriberCollapsed = counter(
  "es_projection_subscriber_collapsed_total",
  "Projection subscriber jobs collapsed before enqueue",
  ["pipeline_name", "subscriber_name"],
);
const subscriberTotal = counter("es_subscriber_total", "Eventing subscriber executions", [
  "pipeline_name",
  "subscriber_name",
  "status",
]);
const subscriberDuration = histogram({
  name: "es_subscriber_duration_milliseconds",
  help: "Eventing subscriber duration",
  labelNames: ["pipeline_name", "subscriber_name"],
});
const handoffTotal = counter(
  "es_handoff_total",
  "First-hop hand-offs that failed to stage, by what became of them",
  ["pipeline_name", "lane_kind", "lane_name", "reason", "outcome"],
);
const projectionRebuildTotal = counter(
  "es_projection_rebuild_total",
  "Rebuilds of one aggregate's projection from its event history started, by why",
  ["projection_kind", "projection_name", "reason"],
);
const subscriberEnqueueTotal = counter(
  "es_subscriber_enqueue_total",
  "Eventing subscriber routing outcomes",
  ["pipeline_name", "subscriber_name", "outcome"],
);

const foldRefoldTotal = counter("es_fold_refold_total", "Out-of-order fold replays", [
  "projection_name",
  "outcome",
]);
const foldRefoldOnMissTotal = counter("es_fold_refold_on_miss_total", "Store-miss fold replays", [
  "projection_name",
  "outcome",
]);
const foldStoreMissProbeTotal = counter(
  "es_fold_store_miss_probe_total",
  "Event-log probes after a fold store miss, by what the fold did next",
  ["projection_name", "outcome"],
);
const foldReadWindowFallbackTotal = counter(
  "es_fold_read_window_fallback_total",
  "Unwindowed retries after a fold read miss",
  ["projection_name", "outcome"],
);
const foldAbsentMissTrustedTotal = counter(
  "es_fold_absent_miss_trusted_total",
  "Authoritative absent fold reads",
  ["projection_name", "skipped"],
);
const foldCacheTotal = counter("es_fold_cache_total", "Fold consistency cache lookups", [
  "projection_name",
  "result",
]);
const foldCacheGetDuration = histogram({
  name: "es_fold_cache_get_duration_milliseconds",
  help: "Fold consistency cache reads",
  labelNames: ["projection_name", "source"],
});
const foldCacheStoreDuration = histogram({
  name: "es_fold_cache_store_duration_milliseconds",
  help: "Fold consistency cache writes",
  labelNames: ["projection_name"],
});
const foldCacheRedisErrorTotal = counter(
  "es_fold_cache_redis_error_total",
  "Fold consistency cache Redis failures",
  ["projection_name", "operation"],
);
const foldCacheEntryBytes = histogram({
  name: "es_fold_cache_entry_bytes",
  help: "Serialized fold consistency cache entry bytes",
  labelNames: ["projection_name"],
});
const foldDedupUnavailableTotal = counter(
  "es_fold_dedup_unavailable_total",
  "Retried folds without an applied-event set",
  ["projection_name", "reason"],
);
const foldDuplicateEventsSkippedTotal = counter(
  "es_fold_duplicate_events_skipped_total",
  "Redelivered fold events skipped",
  ["projection_name"],
);
const foldBlindReapplyEvents = histogram({
  name: "es_fold_blind_reapply_events",
  help: "Events blindly reapplied by a fold retry",
  labelNames: ["projection_name"],
});
const foldPostStoreFailureTotal = counter(
  "es_fold_post_store_failure_total",
  "Fold failures after durable state storage",
  ["projection_name", "stage"],
);

const processManagerTotal = counter("es_process_manager_total", "Process-manager evolutions", [
  "process_name",
  "input_kind",
  "outcome",
]);
const processManagerDuration = histogram({
  name: "es_process_manager_duration_milliseconds",
  help: "Process-manager evolution duration",
  labelNames: ["process_name", "input_kind"],
});
const processOutboxTotal = counter("es_process_outbox_total", "Process-manager outbox attempts", [
  "process_name",
  "intent_type",
  "status",
]);
const processOutboxStuckDrains = counter(
  "es_process_outbox_stuck_drains_total",
  "Abandoned process-manager outbox drains",
  ["process_name"],
);
const processOutboxPressureLimit = facadeGauge({
  name: "es_process_outbox_pressure_limit",
  description: "Outbox intents one process may run at once under database pressure; 0 is paused",
});
const processOutboxPressurePausedSeconds = counter(
  "es_process_outbox_pressure_paused_seconds_total",
  "Seconds outbox work spent paused for database pressure",
  ["mode"],
);
const processOutboxPressureHeld = counter(
  "es_process_outbox_pressure_held_total",
  "Outbox drains and intents held back for database pressure",
  ["mode", "held"],
);
const processOutboxDuration = histogram({
  name: "es_process_outbox_duration_milliseconds",
  help: "Process-manager outbox attempt duration",
  labelNames: ["process_name", "intent_type"],
});
const processWakeLag = histogram({
  name: "es_process_wake_lag_milliseconds",
  help: "Process-manager wake delay",
  labelNames: ["process_name"],
});
const processOutboxDispatchLag = histogram({
  name: "es_process_outbox_dispatch_lag_milliseconds",
  help: "Process-manager outbox dispatch delay",
  labelNames: ["process_name"],
});
const processIntentsSuppressed = counter(
  "es_process_intents_suppressed_total",
  "Already-dispatched process-manager intents suppressed",
  ["process_name"],
);
const jobsProjectGone = counter(
  "es_jobs_project_gone_total",
  "Jobs and outbox messages completed as no-ops because their project no longer exists",
  ["queue", "job_type"],
);

export const incrementEsProjectionTotal = ({
  pipelineName,
  projectionKind,
  projectionName,
  status,
}: {
  pipelineName: string;
  projectionKind: "fold" | "map" | "state";
  projectionName: string;
  status: "completed" | "failed";
}) => projectionTotal.labels(pipelineName, projectionKind, projectionName, status).inc();
export const observeEsProjectionDuration = ({
  pipelineName,
  projectionKind,
  projectionName,
  durationMs,
}: {
  pipelineName: string;
  projectionKind: "fold" | "map" | "state";
  projectionName: string;
  durationMs: number;
}) => projectionDuration.labels(pipelineName, projectionKind, projectionName).observe(durationMs);
/** `waiting`: the handler waits on work still running elsewhere and the queue re-runs it. */
export type CommandOutcome = "completed" | "failed" | "waiting";
export const incrementEsCommandTotal = (
  pipelineName: string,
  commandType: string,
  status: CommandOutcome,
) => commandTotal.labels(pipelineName, commandType, status).inc();
export const observeEsCommandDuration = (
  pipelineName: string,
  commandType: string,
  durationMs: number,
) => commandDuration.labels(pipelineName, commandType).observe(durationMs);
export const incrementEsFoldProjectionTotal = ({
  pipelineName,
  projectionName,
  status,
}: {
  pipelineName: string;
  projectionName: string;
  status: "completed" | "failed";
}) => {
  foldTotal.labels(pipelineName, projectionName, status).inc();
  incrementEsProjectionTotal({
    pipelineName,
    projectionKind: "fold",
    projectionName,
    status,
  });
};
export const observeEsFoldProjectionDuration = ({
  pipelineName,
  projectionName,
  durationMs,
}: {
  pipelineName: string;
  projectionName: string;
  durationMs: number;
}) => {
  foldDuration.labels(pipelineName, projectionName).observe(durationMs);
  observeEsProjectionDuration({
    pipelineName,
    projectionKind: "fold",
    projectionName,
    durationMs,
  });
};
export const incrementEsMapProjectionTotal = ({
  pipelineName,
  projectionName,
  status,
}: {
  pipelineName: string;
  projectionName: string;
  status: "completed" | "failed";
}) => {
  mapTotal.labels(pipelineName, projectionName, status).inc();
  incrementEsProjectionTotal({
    pipelineName,
    projectionKind: "map",
    projectionName,
    status,
  });
};
export const observeEsMapProjectionDuration = ({
  pipelineName,
  projectionName,
  durationMs,
}: {
  pipelineName: string;
  projectionName: string;
  durationMs: number;
}) => {
  mapDuration.labels(pipelineName, projectionName).observe(durationMs);
  observeEsProjectionDuration({
    pipelineName,
    projectionKind: "map",
    projectionName,
    durationMs,
  });
};
export const incrementEsMapProjectionEnqueueTotal = ({
  pipelineName,
  projectionName,
  outcome,
  count = 1,
}: {
  pipelineName: string;
  projectionName: string;
  outcome: "queued" | "filtered";
  count?: number;
}) => {
  if (count > 0) mapEnqueueTotal.labels(pipelineName, projectionName, outcome).inc(count);
};
export const incrementEsProjectionSubscriberTotal = (
  pipelineName: string,
  subscriberName: string,
  status: "completed" | "failed" | "skipped",
) => projectionSubscriberTotal.labels(pipelineName, subscriberName, status).inc();
export const observeEsProjectionSubscriberDuration = (
  pipelineName: string,
  subscriberName: string,
  durationMs: number,
) => projectionSubscriberDuration.labels(pipelineName, subscriberName).observe(durationMs);
export const incrementEsProjectionSubscriberCollapsedTotal = (
  pipelineName: string,
  subscriberName: string,
  skipped: number,
) => projectionSubscriberCollapsed.labels(pipelineName, subscriberName).inc(skipped);
export const incrementEsSubscriberTotal = ({
  pipelineName,
  subscriberName,
  status,
}: {
  pipelineName: string;
  subscriberName: string;
  status: "completed" | "failed";
}) => subscriberTotal.labels(pipelineName, subscriberName, status).inc();
export const observeEsSubscriberDuration = ({
  pipelineName,
  subscriberName,
  durationMs,
}: {
  pipelineName: string;
  subscriberName: string;
  durationMs: number;
}) => subscriberDuration.labels(pipelineName, subscriberName).observe(durationMs);
/**
 * `unrecorded` is the residual loss: the outbox write itself failed, so
 * nothing will re-drive the lane. `redriven` counts a re-staged row, whose
 * refusal is no longer known. Every outcome counts outbox rows.
 */
export const incrementEsHandoffTotal = ({
  pipelineName,
  laneKind,
  laneName,
  reason,
  outcome,
  rows = 1,
}: {
  pipelineName: string;
  laneKind: HandoffLaneKind | "command";
  laneName: string;
  rows?: number;
} & (
  | { outcome: "recorded" | "unrecorded"; reason: HandoffRefusal }
  | { outcome: "redriven"; reason: "none" }
)) => handoffTotal.labels(pipelineName, laneKind, laneName, reason, outcome).inc(rows);

/**
 * Counted as the history read starts: once for all the events one rebuild covers, and again
 * when its job retries. `es_handoff_total` counts the missed events themselves.
 */
export const incrementEsProjectionRebuildTotal = ({
  projectionKind,
  projectionName,
  reason,
}: {
  projectionKind: "fold" | "state";
  projectionName: string;
  reason: "missed_handoff" | "store_miss" | "out_of_order" | "erasure";
}) => projectionRebuildTotal.labels(projectionKind, projectionName, reason).inc();
export const incrementEsSubscriberEnqueueTotal = ({
  pipelineName,
  subscriberName,
  outcome,
}: {
  pipelineName: string;
  subscriberName: string;
  outcome: "filtered" | "staged" | "referenced" | "failed";
}) => subscriberEnqueueTotal.labels(pipelineName, subscriberName, outcome).inc();

/**
 * Fold refold outcomes: performed, declined, unavailable, or incomplete.
 */
export const incrementEsFoldRefoldTotal = (
  projectionName: string,
  outcome: "performed" | "declined" | "unavailable" | "incomplete",
) => foldRefoldTotal.labels(projectionName, outcome).inc();
export const incrementEsFoldRefoldOnMissTotal = (
  projectionName: string,
  outcome: "performed" | "absent",
) => foldRefoldOnMissTotal.labels(projectionName, outcome).inc();
export const incrementEsFoldStoreMissProbeTotal = (
  projectionName: string,
  outcome:
    | "new_aggregate"
    | "retried_state_not_visible"
    | "retried_log_not_visible"
    | "refold_after_retries",
) => foldStoreMissProbeTotal.labels(projectionName, outcome).inc();
export const incrementEsFoldReadWindowFallbackTotal = (
  projectionName: string,
  outcome: "recovered" | "absent",
) => foldReadWindowFallbackTotal.labels(projectionName, outcome).inc();
export const incrementEsFoldAbsentMissTrustedTotal = (
  projectionName: string,
  skipped: "fallback_read" | "refold",
) => foldAbsentMissTrustedTotal.labels(projectionName, skipped).inc();
export const incrementEsFoldCacheTotal = (
  projectionName: string,
  result: "hit" | "miss" | "fallback_error",
) => foldCacheTotal.labels(projectionName, result).inc();
export const observeEsFoldCacheGetDuration = (
  projectionName: string,
  source: "redis" | "clickhouse",
  durationMs: number,
) => foldCacheGetDuration.labels(projectionName, source).observe(durationMs);
export const observeEsFoldCacheStoreDuration = (projectionName: string, durationMs: number) =>
  foldCacheStoreDuration.labels(projectionName).observe(durationMs);
export const incrementEsFoldCacheRedisError = (
  projectionName: string,
  operation: "get" | "set" | "del" | "expire",
) => foldCacheRedisErrorTotal.labels(projectionName, operation).inc();
export const observeEsFoldCacheEntryBytes = (projectionName: string, bytes: number) =>
  foldCacheEntryBytes.labels(projectionName).observe(bytes);
export const incrementEsFoldDedupUnavailable = (
  projectionName: string,
  reason: "cache_miss" | "read_error" | "unreadable" | "legacy_entry",
) => foldDedupUnavailableTotal.labels(projectionName, reason).inc();
export const incrementEsFoldDuplicateEventsSkipped = (projectionName: string, count = 1) =>
  foldDuplicateEventsSkippedTotal.labels(projectionName).inc(count);
export const observeEsFoldBlindReapplyEvents = (projectionName: string, events: number) =>
  foldBlindReapplyEvents.labels(projectionName).observe(events);
export const incrementEsFoldPostStoreFailure = ({
  projectionName,
  stage,
}: {
  projectionName: string;
  stage: "subscriber_dispatch";
}) => foldPostStoreFailureTotal.labels(projectionName, stage).inc();

export const incrementEsProcessManagerTotal = ({
  processName,
  inputKind,
  outcome,
}: {
  processName: string;
  inputKind: "event" | "wake" | "signal";
  outcome:
    | "committed"
    | "duplicate_event"
    | "duplicate_signal"
    | "process_not_found"
    | "stale_wake"
    | "revision_conflict"
    | "failed";
}) => processManagerTotal.labels(processName, inputKind, outcome).inc();
export const observeEsProcessManagerDuration = ({
  processName,
  inputKind,
  durationMs,
}: {
  processName: string;
  inputKind: "event" | "wake" | "signal";
  durationMs: number;
}) => processManagerDuration.labels(processName, inputKind).observe(durationMs);
export const incrementEsProcessOutboxTotal = ({
  processName,
  intentType,
  status,
}: {
  processName: string;
  intentType: string;
  status: "dispatched" | "retried" | "dead" | "fenced" | "released";
}) => processOutboxTotal.labels(processName, intentType, status).inc();
export const setEsProcessOutboxPressureLimit = ({
  mode,
  limit,
}: {
  mode: "observe" | "enforce";
  limit: number;
}) => processOutboxPressureLimit.set(limit, { mode });
export const addEsProcessOutboxPressurePausedSeconds = ({
  mode,
  seconds,
}: {
  mode: "observe" | "enforce";
  seconds: number;
}) => processOutboxPressurePausedSeconds.labels(mode).inc(seconds);
/** In observe mode an estimate of what enforce would hold. A held drain may have had no message. */
export const incrementEsProcessOutboxPressureHeld = ({
  mode,
  held,
}: {
  mode: "observe" | "enforce";
  held: "drain" | "intent";
}) => processOutboxPressureHeld.labels(mode, held).inc();
export const incrementEsProcessOutboxStuckDrains = ({ processName }: { processName: string }) =>
  processOutboxStuckDrains.labels(processName).inc();
export const observeEsProcessOutboxDuration = ({
  processName,
  intentType,
  durationMs,
}: {
  processName: string;
  intentType: string;
  durationMs: number;
}) => processOutboxDuration.labels(processName, intentType).observe(durationMs);
export const observeEsProcessWakeLag = ({
  processName,
  lagMs,
}: {
  processName: string;
  lagMs: number;
}) => processWakeLag.labels(processName).observe(Math.max(0, lagMs));
export const observeEsProcessOutboxDispatchLag = ({
  processName,
  lagMs,
}: {
  processName: string;
  lagMs: number;
}) => processOutboxDispatchLag.labels(processName).observe(Math.max(0, lagMs));
export const incrementEsProcessIntentsSuppressed = ({
  processName,
  count,
}: {
  processName: string;
  count: number;
}) => processIntentsSuppressed.labels(processName).inc(count);

/**
 * Counts jobs and outbox messages completed as no-ops because their project no longer
 * exists. `count` is the number of payloads, not batches: a coalesced batch adds its size.
 */
export const incrementEsJobsProjectGone = ({
  queue,
  jobType,
  count,
}: {
  queue: string;
  jobType: string;
  count: number;
}) => jobsProjectGone.labels(queue, jobType).inc(count);

/**
 * Store-side metrics series. Colocated with es_* family and the code that increments them.
 */
const eventsStoredTotal = counter(
  "event_sourcing_events_stored_total",
  "Total number of events stored by event sourcing pipelines",
  ["pipeline_name"],
);

const storeDurationMs = histogram({
  name: "event_sourcing_store_duration_milliseconds",
  help: "Duration of storeEvents (store + projection dispatch) in milliseconds",
  labelNames: ["pipeline_name"],
});

/** Counts the events a pipeline stored, on `event_sourcing_events_stored_total`. */
export const incrementEventSourcingEventsStored = ({
  pipelineName,
  count,
}: {
  pipelineName: string;
  count: number;
}) => eventsStoredTotal.labels(pipelineName).inc(count);
/** Times one `storeEvents` call on `event_sourcing_store_duration_milliseconds`. */
export const observeEventSourcingStoreDuration = ({
  pipelineName,
  durationMs,
}: {
  pipelineName: string;
  durationMs: number;
}) => storeDurationMs.labels(pipelineName).observe(durationMs);

export async function withMetrics<T>({
  fn,
  onComplete,
  onFail,
}: {
  fn: () => Promise<T>;
  onComplete: (durationMs: number) => void;
  onFail: (durationMs: number) => void;
}): Promise<T> {
  const start = performance.now();
  try {
    const result = await fn();
    onComplete(performance.now() - start);
    return result;
  } catch (error) {
    onFail(performance.now() - start);
    throw error;
  }
}

const eventLogIndexReadTotal = counter(
  "es_event_log_index_read_total",
  "Event log reads by how they were bounded: the aggregate index, an event id's time, or unbounded",
  ["read", "outcome"],
);

/** How one event log read was bounded (dev/docs/plans/id-index-2026-10-10.md §4). */
export type EventLogIndexReadOutcome =
  | "index_hit"
  | "index_miss"
  | "unindexed"
  | "window_hit"
  | "window_fallback"
  | "not_ksuid";

/** Counts one event log read by how its time bound was chosen. */
export const incrementEventLogIndexRead = ({
  read,
  outcome,
}: {
  read: "aggregate" | "event" | "replay" | "trace";
  outcome: EventLogIndexReadOutcome;
}) => eventLogIndexReadTotal.labels(read, outcome).inc();
