import type { SessionWorkingContext } from "@langwatch/coding-agent-contract";

/**
 * The durable "context the session last declared" the contribute command stamps fact rows
 * from.
 */
export abstract class CodingAgentSessionContextMemoRepository {
  /**
   * The one key shape both memo adapters store a context under. A subagent's
   * declaration is kept apart from its session's, so one subagent working in
   * another checkout never moves the stamp of the main thread or of another
   * subagent.
   */
  static memoKey({
    tenantId,
    sessionId,
    agentId,
  }: {
    tenantId: string;
    sessionId: string;
    agentId?: string;
  }): string {
    const sessionKey = `coding-agent:session-context:${tenantId}:${sessionId}`;
    return agentId ? `${sessionKey}:agent:${agentId}` : sessionKey;
  }

  abstract find(params: {
    tenantId: string;
    sessionId: string;
    /** The subagent whose own declaration to read; absent reads the session's. */
    agentId?: string;
  }): Promise<SessionWorkingContext | null>;
  abstract set(params: {
    tenantId: string;
    sessionId: string;
    /** The subagent that declared; absent writes the session's. */
    agentId?: string;
    context: SessionWorkingContext;
  }): Promise<void>;
}

/**
 * Matches `USAGE_SESSION_WINDOW_MS`: a session older than the usage read's own
 * window prices nothing, so its memo has nothing left to stamp for.
 */
export const SESSION_CONTEXT_MEMO_TTL_SECONDS = 180 * 24 * 60 * 60;
