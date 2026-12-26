import {
  TRACE_ERASURE_OWNER_DELAY_MS,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  type TraceRemovalState,
} from "@langwatch/trace-contract";

/** KSUID resources: the subject's name without hyphens (record §3.2). */
export const TRACE_REMOVAL_KSUID_RESOURCE = "traceremoval";
export const TRACE_ERASURE_KSUID_RESOURCE = "traceerasure";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How old the 'deleted' rows are before trace erases (ADR-217 §9.15): the 60 seconds in which a
 * process that read before them may still store the trace, and 10 for the rows' own insert.
 */
export const TRACE_ERASURE_MARK_AGE_MS = TRACE_ERASURE_OWNER_DELAY_MS + 10_000;

/** When trace's own erase first runs: 20 seconds for the rows to be written, then their age. */
export const TRACE_ERASURE_FIRST_RUN_MS = TRACE_ERASURE_MARK_AGE_MS + 20_000;

export type TraceRemovalRowState = "archived" | "restored" | "deleted";

/** One `trace_removals` row: ids and times only, never trace content. */
export type TraceRemovalRow = {
  tenantId: string;
  traceId: string;
  state: TraceRemovalRowState;
  occurredAt: number;
  removedAt: number;
  removedByUserId: string;
  eraseAt: number | null;
  requestId: string;
  /** The row's version: the event's time, or for a 'deleted' row when it was written. */
  updatedAt: number;
};

/** What one removal event writes to `trace_removals`; every row names `tenantId`. */
export type TraceRemovalRecord = { tenantId: string; rows: TraceRemovalRow[] };

/** Splits a selection into event-sized chunks, keeping order and dropping repeats. */
export function chunkTraceIds(
  traceIds: readonly string[],
  size: number = TRACE_REMOVAL_EVENT_CHUNK_SIZE,
): string[][] {
  const unique = [...new Set(traceIds)];
  const chunks: string[][] = [];
  for (let start = 0; start < unique.length; start += size) {
    chunks.push(unique.slice(start, start + size));
  }
  return chunks;
}

/** How far a client's clock may run ahead of ours before a trace's start misleads the floor. */
const ERASURE_FLOOR_MARGIN_MS = 7 * DAY_MS;

/**
 * The time before which we received no fact about these traces, a week before the first was seen.
 * Left out when any trace's is unknown, so an owner's read of the log is then not narrowed.
 */
export function erasureFloorOf({
  traceIds,
  firstSeen,
}: {
  traceIds: readonly string[];
  firstSeen: ReadonlyMap<string, number>;
}): { tracesFromMs?: number } {
  let floor = Number.POSITIVE_INFINITY;
  for (const traceId of traceIds) {
    const seen = firstSeen.get(traceId);
    if (seen === undefined) return {};
    floor = Math.min(floor, seen - ERASURE_FLOOR_MARGIN_MS);
  }
  return Number.isFinite(floor) && floor > 0 ? { tracesFromMs: Math.floor(floor) } : {};
}

/** When retention erases a trace that started at `occurredAt`; null when kept forever (0 days). */
export function retentionEraseOf({
  occurredAt,
  retentionDays,
}: {
  occurredAt: number;
  retentionDays: number;
}): { eraseAt: number | null } {
  return { eraseAt: retentionDays <= 0 ? null : occurredAt + retentionDays * DAY_MS };
}

/** The earliest erase date of a selection, or null when none is ever erased by retention. */
export function earliestEraseOf(eraseDates: readonly (number | null)[]): {
  eraseAt: number | null;
} {
  const finite = eraseDates.filter((value): value is number => value !== null);
  return { eraseAt: finite.length === 0 ? null : Math.min(...finite) };
}

type TraceRemovalStateOf = {
  state: TraceRemovalState;
  removedAt: number | null;
  removedByUserId: string | null;
  eraseAt: number | null;
  requestId: string | null;
};

/** A trace's removal state from its latest row; no row, or a restored one, reads visible. */
export function removalStateOf(row: TraceRemovalRow | undefined): TraceRemovalStateOf {
  if (!row || row.state === "restored") {
    return {
      state: "visible",
      removedAt: null,
      removedByUserId: null,
      eraseAt: null,
      requestId: null,
    };
  }
  return {
    state: row.state,
    removedAt: row.removedAt,
    removedByUserId: row.removedByUserId,
    eraseAt: row.state === "archived" ? row.eraseAt : null,
    requestId: row.state === "deleted" ? row.requestId : null,
  };
}

/** The latest row per trace, a 'deleted' row winning over any later one: deletion is final. */
export function latestRemovalRows(rows: readonly TraceRemovalRow[]): Map<string, TraceRemovalRow> {
  const latest = new Map<string, TraceRemovalRow>();
  for (const row of rows) {
    const current = latest.get(row.traceId);
    if (current?.state === "deleted") continue;
    if (!current || row.state === "deleted" || row.updatedAt >= current.updatedAt) {
      latest.set(row.traceId, row);
    }
  }
  return latest;
}

/** The Data deletion page's short label of a request, as its history and record show it. */
export function erasureRequestLabel({ requestId }: { requestId: string }): string {
  return `DR-${requestId.slice(-4).toUpperCase()}`;
}

/** The path of a request's record on Settings, Data deletion. */
export function erasureRecordPath({ requestId }: { requestId: string }): string {
  return `/settings/data-deletion?request=${encodeURIComponent(requestId)}`;
}
