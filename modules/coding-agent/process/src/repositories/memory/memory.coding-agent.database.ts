import type {
  CodingAgentSession,
  CodingAgentSessionEventRecord,
  CodingAgentSessionMetricSeriesRecord,
  CodingAgentTraceSessionRecord,
} from "@langwatch/coding-agent-contract";

/** One stored session and the fold events already applied to it. */
interface MemoryStoredSession {
  row: CodingAgentSession;
  appliedEventIds: string[];
}

/**
 * The one store behind the memory tier, the way one ClickHouse endpoint holds
 * every coding-agent projection: a session written through `sessions` is what
 * `traceSessions` and `sessionEvents` are read against in the same test.
 */
export class MemoryCodingAgentDatabase {
  static create(): MemoryCodingAgentDatabase {
    return new MemoryCodingAgentDatabase();
  }

  readonly sessions = new Map<string, MemoryStoredSession>();
  readonly traceSessions = new Map<string, CodingAgentTraceSessionRecord>();
  readonly sessionEvents: CodingAgentSessionEventRecord[] = [];
  readonly metricSeries: CodingAgentSessionMetricSeriesRecord[] = [];

  readonly #removedTraces = new Set<string>();
  readonly #deletedTraces = new Set<string>();

  private constructor() {}

  /** What `trace_removals` holds: a delete is final, an archive can be restored. */
  recordTraceRemoval({
    tenantId,
    traceId,
    state,
  }: {
    tenantId: string;
    traceId: string;
    state: "archived" | "deleted" | "restored";
  }): void {
    const key = MemoryCodingAgentDatabase.key(tenantId, traceId);
    if (state === "deleted") this.#deletedTraces.add(key);
    if (state === "archived") this.#removedTraces.add(key);
    if (state === "restored") this.#removedTraces.delete(key);
  }

  isRemovedTrace({ tenantId, traceId }: { tenantId: string; traceId: string }): boolean {
    const key = MemoryCodingAgentDatabase.key(tenantId, traceId);
    return this.#removedTraces.has(key) || this.#deletedTraces.has(key);
  }

  /** The traces the trace map files under one session. */
  mappedTraceIdsOf({ tenantId, sessionId }: { tenantId: string; sessionId: string }): string[] {
    return [...this.traceSessions.values()]
      .filter((record) => record.tenantId === tenantId && record.sessionId === sessionId)
      .map((record) => record.traceId);
  }

  /** The one key shape a tenant-scoped row is held under. */
  static key(tenantId: string, id: string): string {
    return `${tenantId}:${id}`;
  }
}
