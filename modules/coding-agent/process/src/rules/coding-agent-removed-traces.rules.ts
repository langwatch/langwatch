import { removedTraceKeys } from "@langwatch/clickhouse-markers";
import type { CodingAgentSession } from "@langwatch/coding-agent-contract";

/**
 * What a session shows once traces it names were archived or deleted (ADR-217). A session all of
 * whose traces were removed is left out. One with some left keeps its tokens, costs and counts,
 * and loses the names and paths that no single trace answers for.
 */
const TRACE_SESSIONS_TABLE = "coding_agent_trace_sessions";

/** How many values each bounded set of the session row holds, its trace ids included. */
export const SESSION_SET_LIMIT = 50;

/** A row with a full trace set may have more traces: the trace map names the others. */
const HAS_MORE_TRACES_SQL = `length(TraceIds) >= ${SESSION_SET_LIMIT}`;

/** Whether the session names a removed trace, in its row or, for a long session, in the map. */
export function sessionHoldsRemovedTraceSql({
  tenantPredicate,
}: {
  tenantPredicate: string;
}): string {
  const removed = removedTraceKeys({ tenantPredicate });
  return `(
    arrayExists(trace_id -> (TenantId, trace_id) IN (${removed}), TraceIds)
    OR (${HAS_MORE_TRACES_SQL} AND (TenantId, SessionId) IN (
      SELECT TenantId, SessionId FROM ${TRACE_SESSIONS_TABLE}
      WHERE ${tenantPredicate} AND (TenantId, TraceId) IN (${removed})
    ))
  )`;
}

/**
 * The sessions a page lists: one that names no trace, or at least one that was not removed.
 * `traceMapPredicate` bounds the trace map's scan, by session or by time.
 */
export function withoutRemovedSessionsSql({
  tenantPredicate,
  traceMapPredicate,
}: {
  tenantPredicate: string;
  traceMapPredicate: string;
}): string {
  const removed = removedTraceKeys({ tenantPredicate });
  return `AND (
    empty(TraceIds)
    OR arrayExists(trace_id -> (TenantId, trace_id) NOT IN (${removed}), TraceIds)
    OR (${HAS_MORE_TRACES_SQL} AND (TenantId, SessionId) IN (
      SELECT TenantId, SessionId FROM ${TRACE_SESSIONS_TABLE}
      WHERE ${tenantPredicate} AND ${traceMapPredicate}
        AND (TenantId, TraceId) NOT IN (${removed})
    ))
  )`;
}

/**
 * Selected beside `*`: whether the session holds a removed trace, and which the row names. These
 * ask `IN` where the page's predicate asks `NOT IN`: ClickHouse fails a sorted, limited read whose
 * select repeats a lambda of its `WHERE` ("structureEquals is not supported for Function").
 */
export function shownSessionColumnsSql({ tenantPredicate }: { tenantPredicate: string }): string {
  return `toUInt8(${sessionHoldsRemovedTraceSql({ tenantPredicate })}) AS HoldsRemovedTrace,
    arrayFilter(
      trace_id -> (TenantId, trace_id) IN (${removedTraceKeys({ tenantPredicate })}),
      TraceIds
    ) AS RemovedTraceIds`;
}

/**
 * The events a page lists: those whose own trace was not removed. One that names no trace stays
 * only while the session holds no removed trace, since it may belong to any of them.
 */
export function withoutRemovedSessionEventsSql(): string {
  const tenantPredicate = "TenantId = {tenantId:String}";
  const removed = removedTraceKeys({ tenantPredicate });
  return `(TenantId, TraceId) NOT IN (${removed})
    AND (TraceId != '' OR (
      SELECT count() FROM ${TRACE_SESSIONS_TABLE}
      WHERE ${tenantPredicate} AND SessionId = {sessionId:String}
        AND (TenantId, TraceId) IN (${removed})
    ) = 0)`;
}

/** A session that holds a removed trace, without what could describe the removed part of it. */
export function withoutUnattributedSessionContent({
  session,
  isRemoved,
}: {
  session: CodingAgentSession;
  isRemoved: (traceId: string) => boolean;
}): CodingAgentSession {
  return {
    ...session,
    traceIds: session.traceIds.filter((traceId) => !isRemoved(traceId)),
    finalRequestId: "",
    title: "",
    titleSource: "",
    steps: [],
    stepStartedAt: [],
    filesTouched: [],
    skills: [],
    subAgentTypes: [],
    slashCommands: [],
    mcpServers: [],
    mcpTools: [],
  };
}

/** The in-memory answer of the same reads. A hidden session still holds its numbers for costs. */
export function readShownSession({
  session,
  mappedTraceIds,
  isRemoved,
}: {
  session: CodingAgentSession;
  /** Every trace the trace map files under this session. */
  mappedTraceIds: readonly string[];
  isRemoved: (traceId: string) => boolean;
}): { isHidden: boolean; session: CodingAgentSession } {
  const hasMoreTraces = session.traceIds.length >= SESSION_SET_LIMIT;
  const named = [...session.traceIds, ...(hasMoreTraces ? mappedTraceIds : [])];
  if (!named.some(isRemoved)) return { isHidden: false, session };
  return {
    isHidden: named.every(isRemoved),
    session: withoutUnattributedSessionContent({ session, isRemoved }),
  };
}
