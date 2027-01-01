/** Private persistence port for the trace-to-session projection. */
import type { CodingAgentTraceSessionRecord } from "@langwatch/coding-agent-contract";

export abstract class CodingAgentTraceSessionRepository {
  abstract ensure(records: CodingAgentTraceSessionRecord[], retentionDays: number): Promise<void>;

  abstract findByTraceId(input: {
    tenantId: string;
    traceId: string;
  }): Promise<CodingAgentTraceSessionRecord | null>;

  /** The session's traces inside the window, newest first, one per trace, at most `limit`. */
  abstract findRecentBySessionId(input: {
    tenantId: string;
    sessionId: string;
    fromMs: number;
    toMs: number;
    limit: number;
  }): Promise<CodingAgentTraceSessionRecord[]>;

  /**
   * Deletes these traces' per-trace rows on the tenant: their session mapping, the session events
   * they produced and those events' declarations copy (ADR-217). The session rows stay.
   */
  abstract eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void>;

  /**
   * Waits until the session rows this erasure replaces are deleted. Throws a wait while a delete
   * still runs, and returns at once where none was asked for.
   */
  abstract settleSessionDeletes(input: {
    tenantId: string;
    sessionIds: readonly string[];
    erasureId: string;
  }): Promise<void>;

  /** The sessions holding any of these traces, from their mapping and their session events. */
  abstract sessionIdsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]>;
}
