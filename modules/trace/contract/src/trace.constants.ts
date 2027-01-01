/** Durable raw ingress fact. Its name, version, and payload are replay compatibility. */
export const SPAN_RECEIVED_EVENT_TYPE = "lw.obs.trace.span_received" as const;
export const SPAN_RECEIVED_EVENT_VERSION_LATEST = "2025-12-14" as const;

export const SPAN_RECEIVED_EVENT_VERSIONS = [SPAN_RECEIVED_EVENT_VERSION_LATEST] as const;

/** Legacy raw-span command accepted by the OTLP ingress boundary. */
export const RECORD_SPAN_COMMAND_TYPE = "lw.obs.trace.record_span" as const;

/** Maximum accepted span age, shared by every Trace ingestion transport. */
export const SPAN_MAX_PAST_MS = 31 * 24 * 60 * 60 * 1000;

/** The furthest an in-process backfill may reach (`OtlpTracesInput.backfillMaxPastDays`). */
export const SPAN_BACKFILL_MAX_PAST_DAYS = 365;

export const SPAN_RECORDED_EVENT_TYPE = "lw.trace.span_recorded" as const;
export const SPAN_RECORDED_EVENT_VERSION_LATEST = "2026-08-27" as const;

export const SPAN_RECORDED_EVENT_VERSIONS = [SPAN_RECORDED_EVENT_VERSION_LATEST] as const;

/**
 * Claim-check twin of span_received (ADR-069): job payload (not event),
 * staging span identity only. Versions array is load-bearing for detecting
 * incompatible changes; consumers fail loudly on unknown versions.
 */
export const SPAN_REFERENCED_PAYLOAD_TYPE = "lw.obs.trace.span_referenced" as const;
export const SPAN_REFERENCED_PAYLOAD_VERSION_LATEST = "2026-07-24" as const;

export const SPAN_REFERENCED_PAYLOAD_VERSIONS = [SPAN_REFERENCED_PAYLOAD_VERSION_LATEST] as const;

export const TOPIC_ASSIGNED_EVENT_TYPE = "lw.obs.trace.topic_assigned" as const;
export const TOPIC_ASSIGNED_EVENT_VERSION_LATEST = "2025-02-01" as const;

export const TOPIC_ASSIGNED_EVENT_VERSIONS = [TOPIC_ASSIGNED_EVENT_VERSION_LATEST] as const;

/**
 * Trace-fold contribution event for a received log record. No live minter
 * since `recordLog` was retired — kept so historical `event_log` replays
 * still reproduce pre-cutover log contributions.
 */
export const LOG_RECORD_RECEIVED_EVENT_TYPE = "lw.obs.trace.log_record_received" as const;
export const LOG_RECORD_RECEIVED_EVENT_VERSION_LATEST = "2026-03-08" as const;

export const LOG_RECORD_RECEIVED_EVENT_VERSIONS = [
  LOG_RECORD_RECEIVED_EVENT_VERSION_LATEST,
] as const;

export const LOG_CONTRIBUTED_EVENT_TYPE = "lw.obs.trace.log_contributed" as const;
export const LOG_CONTRIBUTED_EVENT_VERSION_LATEST = "2026-07-17" as const;

export const METRIC_DATA_POINT_CORRELATED_EVENT_TYPE =
  "lw.obs.trace.metric_data_point_correlated" as const;
export const METRIC_DATA_POINT_CORRELATED_EVENT_VERSION_LATEST = "2026-07-15" as const;

/**
 * How many metric exemplars correlate to a trace — NOT how many metric data
 * points its metrics produced; trace folds only see the trace-scoped
 * correlation events. Replaces the legacy `metric_record_count` key.
 */
export const METRIC_EXEMPLAR_CORRELATION_COUNT_ATTRIBUTE =
  "langwatch.reserved.metric_exemplar_correlation_count" as const;

export const ORIGIN_RESOLVED_EVENT_TYPE = "lw.obs.trace.origin_resolved" as const;
export const ORIGIN_RESOLVED_EVENT_VERSION_LATEST = "2026-03-13" as const;

export const ORIGIN_RESOLVED_EVENT_VERSIONS = [ORIGIN_RESOLVED_EVENT_VERSION_LATEST] as const;

export const ANNOTATION_ADDED_EVENT_TYPE = "lw.obs.trace.annotation_added" as const;
export const ANNOTATION_ADDED_EVENT_VERSION_LATEST = "2026-03-25" as const;

export const ANNOTATION_ADDED_EVENT_VERSIONS = [ANNOTATION_ADDED_EVENT_VERSION_LATEST] as const;

export const ANNOTATION_REMOVED_EVENT_TYPE = "lw.obs.trace.annotation_removed" as const;
export const ANNOTATION_REMOVED_EVENT_VERSION_LATEST = "2026-03-25" as const;

export const ANNOTATION_REMOVED_EVENT_VERSIONS = [ANNOTATION_REMOVED_EVENT_VERSION_LATEST] as const;

export const ANNOTATIONS_BULK_SYNCED_EVENT_TYPE = "lw.obs.trace.annotations_bulk_synced" as const;
export const ANNOTATIONS_BULK_SYNCED_EVENT_VERSION_LATEST = "2026-03-25" as const;

export const ANNOTATIONS_BULK_SYNCED_EVENT_VERSIONS = [
  ANNOTATIONS_BULK_SYNCED_EVENT_VERSION_LATEST,
] as const;

export const TRACE_NAME_CHANGED_EVENT_TYPE = "lw.obs.trace.trace_name_changed" as const;
export const TRACE_NAME_CHANGED_EVENT_VERSION_LATEST = "2026-05-07" as const;

export const TRACE_NAME_CHANGED_EVENT_VERSIONS = [TRACE_NAME_CHANGED_EVENT_VERSION_LATEST] as const;

/** An evaluation's outcome recorded on its trace, so the trace fold copies it (trace ADR-003). */
export const EVALUATION_OUTCOME_RECORDED_EVENT_TYPE =
  "lw.obs.trace.evaluation_outcome_recorded" as const;
export const EVALUATION_OUTCOME_RECORDED_EVENT_VERSION_LATEST = "2026-11-12" as const;

export const EVALUATION_OUTCOME_RECORDED_EVENT_VERSIONS = [
  EVALUATION_OUTCOME_RECORDED_EVENT_VERSION_LATEST,
] as const;

/** The longest evaluator name or label an outcome carries; the recorder truncates past it. */
export const EVALUATION_OUTCOME_TEXT_MAX_LENGTH = 256;

/** The latest evaluation time an outcome may carry: the row's TTL casts it to DateTime (2106). */
export const EVALUATION_OUTCOME_OCCURRED_AT_MAX_MS = 4_294_967_295_000;

export const TRACE_PROCESSING_EVENT_TYPES = [
  SPAN_RECEIVED_EVENT_TYPE,
  SPAN_RECORDED_EVENT_TYPE,
  TOPIC_ASSIGNED_EVENT_TYPE,
  LOG_RECORD_RECEIVED_EVENT_TYPE,
  LOG_CONTRIBUTED_EVENT_TYPE,
  METRIC_DATA_POINT_CORRELATED_EVENT_TYPE,
  ORIGIN_RESOLVED_EVENT_TYPE,
  ANNOTATION_ADDED_EVENT_TYPE,
  ANNOTATION_REMOVED_EVENT_TYPE,
  ANNOTATIONS_BULK_SYNCED_EVENT_TYPE,
  TRACE_NAME_CHANGED_EVENT_TYPE,
  EVALUATION_OUTCOME_RECORDED_EVENT_TYPE,
] as const;

export type TraceProcessingEventType = (typeof TRACE_PROCESSING_EVENT_TYPES)[number];

export const RECORD_TRACE_SPAN_COMMAND_TYPE = "lw.trace.record_span" as const;
export const ASSIGN_TOPIC_COMMAND_TYPE = "lw.obs.trace.assign_topic" as const;
export const RECORD_LOG_CONTRIBUTION_COMMAND_TYPE = "lw.obs.trace.record_log_contribution" as const;
export const RECORD_METRIC_CORRELATION_COMMAND_TYPE =
  "lw.obs.trace.record_metric_correlation" as const;
export const RESOLVE_ORIGIN_COMMAND_TYPE = "lw.obs.trace.resolve_origin" as const;
export const ADD_ANNOTATION_COMMAND_TYPE = "lw.obs.trace.add_annotation" as const;
export const REMOVE_ANNOTATION_COMMAND_TYPE = "lw.obs.trace.remove_annotation" as const;
export const BULK_SYNC_ANNOTATIONS_COMMAND_TYPE = "lw.obs.trace.bulk_sync_annotations" as const;
export const CHANGE_TRACE_NAME_COMMAND_TYPE = "lw.obs.trace.change_trace_name" as const;
export const RECORD_EVALUATION_OUTCOME_COMMAND_TYPE =
  "lw.obs.trace.record_evaluation_outcome" as const;

export const TRACE_PROCESSING_COMMAND_TYPES = [
  RECORD_SPAN_COMMAND_TYPE,
  RECORD_TRACE_SPAN_COMMAND_TYPE,
  ASSIGN_TOPIC_COMMAND_TYPE,
  RECORD_LOG_CONTRIBUTION_COMMAND_TYPE,
  RECORD_METRIC_CORRELATION_COMMAND_TYPE,
  RESOLVE_ORIGIN_COMMAND_TYPE,
  ADD_ANNOTATION_COMMAND_TYPE,
  REMOVE_ANNOTATION_COMMAND_TYPE,
  BULK_SYNC_ANNOTATIONS_COMMAND_TYPE,
  CHANGE_TRACE_NAME_COMMAND_TYPE,
  RECORD_EVALUATION_OUTCOME_COMMAND_TYPE,
] as const;

/**
 * Domain rules for the user-editable trace name. These mirror the schema
 * literals in `events.ts` so the UI, the command, and the projection all
 * read the same numbers.
 */
export const TRACE_NAME_MIN_LENGTH = 1;
export const TRACE_NAME_MAX_LENGTH = 200;

export type TraceProcessingCommandType = (typeof TRACE_PROCESSING_COMMAND_TYPES)[number];

/** The stamp immediately before the storage-anchor split (ADR-087). On a pre-split
 * row, OccurredAt is the partition key; readers derive both anchor and span baseline
 * from it, and the row heals on its next write without refold. */
export const TRACE_SUMMARY_PROJECTION_VERSION_PRE_STORAGE_ANCHOR = "2026-05-07" as const;

/** Schema-snapshot version (calendar date). Bumped on storage-anchor split
 * (ADR-087): OccurredAt now frozen at first-observed time; span baseline moved
 * to EarliestSpanStartMs. Not a refold trigger. */
export const TRACE_SUMMARY_PROJECTION_VERSION_LATEST = "2026-08-06" as const;

/** Whether a row was written at or after the storage-anchor split (ADR-087).
 * Gated on the pre-split stamp (not latest) to remain valid through future version
 * bumps; lexicographic order = chronological, so missing stamp stays on legacy path. */
export function isStorageAnchoredVersion(version: string | undefined): boolean {
  return (version ?? "") > TRACE_SUMMARY_PROJECTION_VERSION_PRE_STORAGE_ANCHOR;
}

/** Subscribers skip traces older than this threshold to avoid re-processing during resyncs. */
export const STALE_TRACE_THRESHOLD_MS = 60 * 60 * 1000; // 1 hour

/**
 * Span name `/api/track_event` and the tracked-event sync subscriber give
 * synthetic event spans (a thumbs-up, a rating) — not actual execution, so
 * excluded from trace timing calculations.
 */
export const TRACK_EVENT_SPAN_NAME = "langwatch.track_event" as const;

/** Span names that represent synthetic events, not real execution. */
export const SYNTHETIC_TRACE_SPAN_NAMES: ReadonlySet<string> = new Set([TRACK_EVENT_SPAN_NAME]);

/** The scope of the spans an agent judge leaves in the trace it judged (ADR-293). */
export const AGENT_JUDGE_SCOPE_NAME = "langwatch.agent_judge" as const;

export const TRACE_SUMMARY_PROJECTION_VERSIONS = [
  "2026-04-23",
  TRACE_SUMMARY_PROJECTION_VERSION_PRE_STORAGE_ANCHOR,
  TRACE_SUMMARY_PROJECTION_VERSION_LATEST,
] as const;

/** Append-coalescing bound for inline recordSpan (ADR-066). Coalesces spans to
 * keep producer off per-item write path; lower than log/metric bounds since spans
 * are capped at 256 KB and drain's byte budget is the real limit. */
export const RECORD_SPAN_COALESCE_MAX_BATCH = 64;

/**
 * Correlation commands share a trace queue group, so coalescing prevents
 * chatty traces from producing one tiny event-log part per item. The drain's
 * 4 MiB byte budget bounds large previews before this count does.
 */
export const TRACE_CORRELATION_COALESCE_MAX_BATCH = 256;

/** A2A v1.0 gRPC and JSON-RPC method names; generic enough to need an A2A context too. */
export const A2A_V1_METHODS: ReadonlySet<string> = new Set([
  "SendMessage",
  "SendStreamingMessage",
  "GetTask",
  "ListTasks",
  "CancelTask",
  "SubscribeToTask",
  "GetExtendedAgentCard",
  "CreateTaskPushNotificationConfig",
  "GetTaskPushNotificationConfig",
  "ListTaskPushNotificationConfig",
  "DeleteTaskPushNotificationConfig",
]);

/** A2A v0.x JSON-RPC method names; specific enough to stand alone. */
export const A2A_V0_METHODS: ReadonlySet<string> = new Set([
  "message/send",
  "message/stream",
  "tasks/get",
  "tasks/cancel",
  "tasks/resubscribe",
  "tasks/pushNotificationConfig/set",
  "tasks/pushNotificationConfig/get",
  "tasks/pushNotificationConfig/list",
  "tasks/pushNotificationConfig/delete",
  "agent/getAuthenticatedExtendedCard",
]);

/** a2a-sdk (Python) traced method names, by the last dotted segment, to their A2A method. */
const A2A_SDK_METHODS: Readonly<Record<string, string>> = {
  send_message: "SendMessage",
  send_message_streaming: "SendStreamingMessage",
  get_task: "GetTask",
  list_tasks: "ListTasks",
  cancel_task: "CancelTask",
  subscribe: "SubscribeToTask",
  resubscribe: "SubscribeToTask",
  get_extended_agent_card: "GetExtendedAgentCard",
  create_task_push_notification_config: "CreateTaskPushNotificationConfig",
  set_task_callback: "CreateTaskPushNotificationConfig",
  get_task_push_notification_config: "GetTaskPushNotificationConfig",
  get_task_callback: "GetTaskPushNotificationConfig",
  list_task_push_notification_configs: "ListTaskPushNotificationConfig",
  delete_task_push_notification_config: "DeleteTaskPushNotificationConfig",
  on_message_send: "SendMessage",
  on_message_send_stream: "SendStreamingMessage",
  on_get_task: "GetTask",
  on_list_tasks: "ListTasks",
  on_cancel_task: "CancelTask",
  on_subscribe_to_task: "SubscribeToTask",
  on_resubscribe_to_task: "SubscribeToTask",
  on_get_extended_agent_card: "GetExtendedAgentCard",
  on_create_task_push_notification_config: "CreateTaskPushNotificationConfig",
  on_set_task_push_notification_config: "CreateTaskPushNotificationConfig",
  on_get_task_push_notification_config: "GetTaskPushNotificationConfig",
  on_list_task_push_notification_configs: "ListTaskPushNotificationConfig",
  on_delete_task_push_notification_config: "DeleteTaskPushNotificationConfig",
};

type A2aRole = "client" | "server" | "unknown";

/** What a span name alone says about an A2A call. */
export type A2aSpanNameMatch =
  | { matched: false }
  | { matched: true; method: string; role: A2aRole };

function a2aSdkRoleOf(path: string): A2aRole {
  if (path.startsWith("client.") || path.includes("transport")) return "client";
  if (path.startsWith("server.") || /handler|dispatcher/.test(path)) return "server";
  return "unknown";
}

/**
 * The A2A call a span name alone shows: `a2a.client|server <Method>`, a gRPC
 * `<pkg>.A2AService/<Method>`, an a2a-sdk dotted name or a v0.x JSON-RPC name.
 * A bare v1 name such as `SendMessage` is not enough: it needs A2A attributes.
 */
export function a2aSpanNameMatch(spanName: string): A2aSpanNameMatch {
  const name = spanName.trim();
  const prefixed = /^a2a\.(client|server)\s+(\S+)$/.exec(name);
  if (prefixed?.[1] && prefixed[2]) {
    const role = prefixed[1] === "client" ? "client" : "server";
    return { matched: true, method: prefixed[2], role };
  }
  const grpc = /^(?:[\w.]+\.)?A2AService\/(\w+)$/.exec(name)?.[1];
  if (grpc && A2A_V1_METHODS.has(grpc)) return { matched: true, method: grpc, role: "unknown" };
  const sdk = /^a2a\.([\w.]+)\.(\w+)$/.exec(name);
  const sdkMethod = sdk?.[2] ? A2A_SDK_METHODS[sdk[2]] : undefined;
  if (sdk?.[1] && sdkMethod) {
    return { matched: true, method: sdkMethod, role: a2aSdkRoleOf(sdk[1]) };
  }
  if (A2A_V0_METHODS.has(name)) return { matched: true, method: name, role: "unknown" };
  return { matched: false };
}

/** Whether a span's name alone marks it as an A2A call (see `a2aSpanNameMatch`). */
export function isA2aSpanName(spanName: string): boolean {
  return a2aSpanNameMatch(spanName).matched;
}

/** Whether a span's name marks an agent call: an A2A call or a gen_ai `invoke_agent` span. */
export function isAgentCallSpanName(spanName: string): boolean {
  return /^invoke_agent(?:\s|$)/.test(spanName.trim()) || isA2aSpanName(spanName);
}
