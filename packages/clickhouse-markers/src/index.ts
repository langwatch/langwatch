/**
 * The column a grant's window applies to, per table: `OccurredAt` trace summaries and analytics,
 * `StartTime` spans, `ScheduledAt` evaluation_runs, `Timestamp` logs, `StartedAt` agent sessions,
 * `BucketStart` minute rollups, `CreatedAt` Instant Eval judgments, `TimeUnixMs` log_records.
 */
export const TENANT_SCOPE_TIME_COLUMNS = [
  "OccurredAt",
  "StartTime",
  "ScheduledAt",
  "Timestamp",
  "StartedAt",
  "BucketStart",
  "CreatedAt",
  "TimeUnixMs",
] as const;
export type TenantScopeTimeColumn = (typeof TENANT_SCOPE_TIME_COLUMNS)[number];

/**
 * The width in milliseconds of a column that holds a bucket's start, not an event's time. A
 * bucket holds rows up to its start plus the width, so a window admits only buckets that lie
 * wholly inside it: a bucket a grant's edge cuts through is left out, never counted past it.
 */
export const TENANT_SCOPE_BUCKET_WIDTH_MS: Readonly<
  Partial<Record<TenantScopeTimeColumn, number>>
> = {
  BucketStart: 60_000,
};

/**
 * Whether every table a column's marker fences carries `TraceId`, so the fence also hides the
 * traces an admin archived or deleted (ADR-217 §4). Coding-agent sessions and the minute rollups
 * carry none, and a log read writes {@link withoutLogsOfRemovedTraces} itself.
 */
export const TENANT_SCOPE_HIDES_REMOVED_TRACES = {
  OccurredAt: true,
  StartTime: true,
  ScheduledAt: true,
  Timestamp: false,
  StartedAt: false,
  BucketStart: false,
} as const satisfies Readonly<Record<TenantScopeTimeColumn, boolean>>;

/** A time column whose tables carry `TraceId`, so its fence can hide or keep removed traces. */
export type TraceBearingTimeColumn = {
  [Column in TenantScopeTimeColumn]: (typeof TENANT_SCOPE_HIDES_REMOVED_TRACES)[Column] extends true
    ? Column
    : never;
}[TenantScopeTimeColumn];

/**
 * The names a keep-archived read may output beside its sums (ADR-217 §4): a chart's dimensions,
 * its period and date, and the analytics builders' names for them. What a sum adds up is free.
 * Anything else outside a sum, a trace id or a content column among them, refuses the statement.
 */
export const KEEP_ARCHIVED_TRACES_OUTPUT_NAMES: ReadonlySet<string> = new Set([
  "LatestOccurredAt",
  "UserId",
  "ConversationId",
  "CustomerId",
  "TopicId",
  "TraceName",
  "HasError",
  "ContainsErrorStatus",
  "Labels",
  "EvaluatorId",
  "Status",
  "Passed",
  "Label",
  "period",
  "date",
  "group_key",
]);

/** The `Attributes` keys a keep-archived read may output: the user, thread, customer and labels. */
export const KEEP_ARCHIVED_TRACES_OUTPUT_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  "langwatch.user_id",
  "gen_ai.conversation.id",
  "langwatch.customer_id",
  "langwatch.labels",
]);

/** coding-agent's copy of the session events that declare attributes, which LangWatchQL joins. */
export const CODING_AGENT_SESSION_DECLARATIONS_TABLE = "coding_agent_session_declarations";

/** The SessionId of the tenantless row coding-agent writes once a target's older rows are in. */
export const SESSION_DECLARATIONS_FILLED_MARKER = "__fill_complete__";

/** The table holding each trace's archive, restore and erasure markers (ADR-217). */
export const TRACE_REMOVALS_TABLE = "trace_removals";

/** The `trace_removals` columns {@link removedTraceKeys} reads, all a reader's grant needs. */
export const TRACE_REMOVAL_READ_COLUMNS = ["TenantId", "TraceId", "State", "UpdatedAt"] as const;

/**
 * `(TenantId, TraceId)` of every trace deleted forever, whatever came later, or whose latest
 * removal is not a restore. `table` qualifies the removals table; a read with no
 * `tenantPredicate` relies on the reader's row policy.
 */
export function removedTraceKeys({
  table = TRACE_REMOVALS_TABLE,
  tenantPredicate,
}: {
  table?: string;
  tenantPredicate?: string;
}): string {
  const where = tenantPredicate === undefined ? "" : ` WHERE ${tenantPredicate}`;
  return (
    `SELECT TenantId, TraceId FROM ${table}${where}` +
    ` GROUP BY TenantId, TraceId` +
    ` HAVING argMax(State, (State = 'deleted', UpdatedAt)) != 'restored'`
  );
}

/** A tenant's last archive, restore or deletion, as a scalar: a freshness probe moves with it. */
export function lastTraceRemoval(tenantPredicate: string): string {
  return `(SELECT max(UpdatedAt) FROM ${TRACE_REMOVALS_TABLE} WHERE ${tenantPredicate})`;
}

/**
 * The removed-trace anti-join (ADR-217 §4): a trace whose latest removal is not a restore is left
 * out. The fence ANDs it into every trace-bearing marker; a read the fence does not expand writes
 * it beside its own tenant predicate, e.g. `TenantId = {tenantId:String}`.
 */
export function withoutRemovedTraces(tenantPredicate: string): string {
  return `(TenantId, ifNull(TraceId, '')) NOT IN (${removedTraceKeys({ tenantPredicate })})`;
}

/** The `log_records` columns that name a log's trace: the one it is read under and its own. */
export const LOG_RECORD_TRACE_ID_COLUMNS = ["CorrelationTraceId", "WireTraceId"] as const;

/**
 * The removed-trace anti-join of `log_records` (ADR-217 §4), which has no `TraceId`: a log that
 * names a removed trace in either column is left out, and one that names no trace stays. No fence
 * adds it, so every read of the table writes it beside its own tenant predicate.
 */
export function withoutLogsOfRemovedTraces(tenantPredicate: string): string {
  return LOG_RECORD_TRACE_ID_COLUMNS.map(
    (column) => `(TenantId, ${column}) NOT IN (${removedTraceKeys({ tenantPredicate })})`,
  ).join(" AND ");
}

/**
 * The anti-join of the keep-archived marker (ADR-217 §4): a trace deleted forever is left out from
 * the moment it is marked, before its rows are erased. Such a trace is never restored, so any
 * 'deleted' row decides.
 */
export function withoutDeletedTraces(tenantPredicate: string): string {
  return `(TenantId, ifNull(TraceId, '')) NOT IN (${deletedTraceKeys({ tenantPredicate })})`;
}

/**
 * `(TenantId, TraceId)` of every trace deleted forever (ADR-217): a deletion is final, so any
 * 'deleted' row decides. A read with no `tenantPredicate` takes every tenant's.
 */
export function deletedTraceKeys({ tenantPredicate }: { tenantPredicate?: string }): string {
  const tenant = tenantPredicate === undefined ? "" : `${tenantPredicate} AND `;
  const where = `WHERE ${tenant}State = 'deleted'`;
  return `SELECT TenantId, TraceId FROM ${TRACE_REMOVALS_TABLE} ${where}`;
}

/** The marker a repository writes where its tenant predicate used to go. */
export function tenantScope(column: TenantScopeTimeColumn): string {
  return `{{tenantScope:${column}}}`;
}

/**
 * The fence that leaves out deleted traces but keeps archived ones (ADR-217 §4), for a read whose
 * output is cost and token sums alone, so an archived trace keeps its cost in every chart. The
 * reader refuses it on a statement that outputs anything else: a trace id, a content column.
 */
export function tenantScopeKeepingArchivedTraces(column: TraceBearingTimeColumn): string {
  return `{{tenantScopeKeepingArchivedTraces:${column}}}`;
}

const isTraceBearing = (column: string): column is TraceBearingTimeColumn =>
  (TENANT_SCOPE_HIDES_REMOVED_TRACES as Readonly<Record<string, boolean>>)[column] === true;

/** `statement` with each trace-bearing {@link tenantScope} marker made the keep-archived one. */
export function keepingArchivedTraces(statement: string): string {
  return statement.replace(/\{\{tenantScope:([A-Za-z_]\w*)\}\}/g, (marker, column: string) =>
    isTraceBearing(column) ? tenantScopeKeepingArchivedTraces(column) : marker,
  );
}

/**
 * The set-only marker: every tenant the proof names, no window. For a side-table subquery whose
 * timestamp is not the trace's; the statement still needs a `tenantScope` marker for the window.
 */
export function tenantSet(): string {
  return "{{tenantSet}}";
}

/**
 * Which statement parameter narrows the fence's held-trace semi-join (ADR-201 §3): the read's
 * trace id, or the millisecond lower bound of its own `StartTime` window.
 */
export type HeldTraceBound = { traceId: string } | { sinceMs: string };

/**
 * ADR-201 §3: the fence with each braid's condition applied, on a span read's outer select only,
 * and owner spans kept to traces the reader holds. Name the read's trace id or `since` parameter
 * so the semi-join reads no wider than the outer read.
 */
export function tenantScopeWithConditions(
  column: TenantScopeTimeColumn,
  held?: HeldTraceBound,
): string {
  if (held === undefined) return `{{tenantScopeWithConditions:${column}}}`;
  const bound = "traceId" in held ? `traceId=${held.traceId}` : `sinceMs=${held.sinceMs}`;
  return `{{tenantScopeWithConditions:${column}:${bound}}}`;
}

/**
 * The latest-version election's marker: tenants and windows alone, so a condition applies after
 * the latest version is chosen. Accepted only as `(TenantId, TraceId, SpanId, UpdatedAt) IN (SELECT
 * TenantId, TraceId, SpanId, max(UpdatedAt) FROM stored_spans WHERE <here>` in a fenced WHERE.
 */
export function tenantScopeForLatestVersion(column: TenantScopeTimeColumn): string {
  return `{{tenantScopeForLatestVersion:${column}}}`;
}
