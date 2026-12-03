import { removedTraceKeys } from "@langwatch/clickhouse-client";

/**
 * The SQL half of `simulation-removed-traces.rules.ts`: which runs a page lists and which of their
 * messages it reads, once traces they name were archived or deleted (ADR-217).
 */
const REMOVED_KEYS = removedTraceKeys({ tenantPredicate: "TenantId = {tenantId:String}" });

/** Empty, or the `alias.` of the run table, needed where the select shadows its columns. */
type RunTableQualifier = "" | "t.";

/** The trace a hook of the run ran under; its state and output are that trace's content. */
const hookTraceIdSql = (t: RunTableQualifier, hook: "setup" | "teardown") =>
  `JSONExtractString(ifNull(${t}Metadata, '{}'), 'langwatch', 'hooks', '${hook}', 'traceId')`;

const runTraceIdsSql = (t: RunTableQualifier) =>
  `arrayConcat(${t}TraceIds, ${t}\`Messages.TraceId\`)`;

const isRemovedSql = (t: RunTableQualifier) => `(${t}TenantId, trace_id) IN (${REMOVED_KEYS})`;
const isNotRemovedSql = (t: RunTableQualifier) =>
  `(${t}TenantId, trace_id) NOT IN (${REMOVED_KEYS})`;

/** The runs a page lists: one that names no trace, or at least one that was not removed. */
export function withoutRemovedRunsSql(t: RunTableQualifier = ""): string {
  return `AND (
    NOT arrayExists(trace_id -> trace_id != '', ${runTraceIdsSql(t)})
    OR arrayExists(trace_id -> trace_id != '' AND ${isNotRemovedSql(t)}, ${runTraceIdsSql(t)})
  )`;
}

/** Whether the run, or a hook of it, names a removed trace. */
export function holdsRemovedTraceSql(t: RunTableQualifier): string {
  return `arrayExists(
    trace_id -> trace_id != '' AND ${isRemovedSql(t)},
    arrayConcat(${runTraceIdsSql(t)}, [${hookTraceIdSql(t, "setup")}, ${hookTraceIdSql(t, "teardown")}])
  )`;
}

/**
 * Selects `HoldsRemovedTrace` and `MessageIsShown`, which the message columns are read through:
 * every message of an untouched run, else those whose own trace was not removed. No select lambda
 * repeats one of `withoutRemovedRunsSql`, or ClickHouse fails a sorted, limited read.
 */
export function shownMessagesSelectSql(t: RunTableQualifier): string {
  return `toUInt8(${holdsRemovedTraceSql(t)}) AS HoldsRemovedTrace,
  arrayMap(
    trace_id -> toUInt8(HoldsRemovedTrace = 0 OR (trace_id != '' AND ${isNotRemovedSql(t)})),
    ${t}\`Messages.TraceId\`
  ) AS MessageIsShown`;
}

/** One `Messages` column cut to the shown messages; needs {@link shownMessagesSelectSql} beside. */
export function shownMessagesSql(
  t: RunTableQualifier,
  column: "Id" | "Role" | "Content" | "TraceId" | "Rest",
): string {
  return `arrayFilter((value, is_shown) -> is_shown, ${t}\`Messages.${column}\`, MessageIsShown)`;
}

/** The run's own trace list without the removed ones. */
export function shownTraceIdsSql(t: RunTableQualifier): string {
  return `arrayFilter(trace_id -> ${isNotRemovedSql(t)}, ${t}TraceIds)`;
}

/** The tenant's last archive, restore or delete: a freshness probe moves with it. */
export const LAST_TRACE_REMOVAL_SQL =
  "(SELECT max(UpdatedAt) FROM trace_removals WHERE TenantId = {tenantId:String})";
