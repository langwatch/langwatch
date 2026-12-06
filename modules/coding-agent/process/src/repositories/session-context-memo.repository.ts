import type {
  SessionAttributes,
  SessionAttributesDeclaration,
  SessionWorkingContext,
} from "@langwatch/coding-agent-contract";

/**
 * The durable "context the session last declared" the contribute command stamps fact rows
 * from.
 */
export abstract class CodingAgentSessionContextMemoRepository {
  /** The one key shape both memo adapters store a session's context under. */
  static memoKey({ tenantId, sessionId }: { tenantId: string; sessionId: string }): string {
    return `coding-agent:session-context:${tenantId}:${sessionId}`;
  }

  /** Where both adapters keep a session's recent attribute declarations. */
  static attributesKey({ tenantId, sessionId }: { tenantId: string; sessionId: string }): string {
    return `coding-agent:session-attributes:${tenantId}:${sessionId}`;
  }

  /** Where both adapters keep the times of a session's recent prompts. */
  static promptsKey({ tenantId, sessionId }: { tenantId: string; sessionId: string }): string {
    return `coding-agent:session-prompts:${tenantId}:${sessionId}`;
  }

  abstract find(params: {
    tenantId: string;
    sessionId: string;
  }): Promise<SessionWorkingContext | null>;
  abstract set(params: {
    tenantId: string;
    sessionId: string;
    context: SessionWorkingContext;
  }): Promise<void>;

  /** Keep one more attribute declaration of the session. */
  abstract addAttributes(params: {
    tenantId: string;
    sessionId: string;
    declaration: SessionAttributesDeclaration;
  }): Promise<void>;
  /** Keep the time of one more prompt of the session, where a prompt hook's set starts. */
  abstract addPrompt(params: { tenantId: string; sessionId: string; atMs: number }): Promise<void>;
  /** The attribute set in effect at `atMs`; empty when none was declared by then. */
  abstract attributesAt(params: {
    tenantId: string;
    sessionId: string;
    atMs: number;
  }): Promise<SessionAttributes>;
}

/**
 * Matches `USAGE_SESSION_WINDOW_MS`: a session older than the usage read's own
 * window prices nothing, so its memo has nothing left to stamp for.
 */
export const SESSION_CONTEXT_MEMO_TTL_SECONDS = 180 * 24 * 60 * 60;
