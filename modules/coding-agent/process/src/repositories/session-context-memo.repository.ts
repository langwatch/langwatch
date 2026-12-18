import { isStampableContext, type SessionWorkingContext } from "@langwatch/coding-agent-contract";

/**
 * The durable "context the session last declared" the contribute command stamps fact rows
 * from.
 */
export abstract class CodingAgentSessionContextMemoRepository {
  /**
   * The key both memo adapters store a context under. Subagent keys live in a
   * namespace of their own, with each part encoded, so no session id can
   * collide with a subagent's key.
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
    if (!agentId) return `coding-agent:session-context:${tenantId}:${sessionId}`;
    return `coding-agent:subagent-context:${[tenantId, sessionId, agentId].map(encodeURIComponent).join(":")}`;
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

/**
 * The context to stamp a record with: its subagent's declaration if it made
 * one, else the session's. Null when the chosen one is missing or incomplete.
 */
export async function findStampableContext({
  memo,
  tenantId,
  sessionId,
  agentId,
}: {
  memo: CodingAgentSessionContextMemoRepository;
  tenantId: string;
  sessionId: string;
  agentId: string;
}): Promise<SessionWorkingContext | null> {
  const own = agentId === "" ? null : await memo.find({ tenantId, sessionId, agentId });
  const context = own ?? (await memo.find({ tenantId, sessionId }));
  return context !== null && isStampableContext(context) ? context : null;
}
