import {
  attributesInEffectAt,
  type SessionAttributes,
  type SessionAttributesDeclaration,
  type SessionWorkingContext,
  withDeclaration,
  withPromptTime,
} from "@langwatch/coding-agent-contract";

import {
  CodingAgentSessionContextMemoRepository,
  SESSION_CONTEXT_MEMO_TTL_SECONDS,
} from "../session-context-memo.repository.ts";

/**
 * How many sessions the no-Redis fallback keeps.
 */
const IN_MEMORY_MEMO_MAX_ENTRIES = 10_000;

/**
 * Test double, and the fallback for a preset with no Redis.
 */
export class MemorySessionContextMemoRepository extends CodingAgentSessionContextMemoRepository {
  private readonly entries = new Map<
    string,
    { context: SessionWorkingContext; expiresAtMs: number }
  >();

  private readonly declarations = new Map<string, SessionAttributesDeclaration[]>();

  private readonly prompts = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {
    super();
  }

  static create(now: () => number = Date.now): MemorySessionContextMemoRepository {
    return new MemorySessionContextMemoRepository(now);
  }

  async find({
    tenantId,
    sessionId,
  }: {
    tenantId: string;
    sessionId: string;
  }): Promise<SessionWorkingContext | null> {
    const key = CodingAgentSessionContextMemoRepository.memoKey({ tenantId, sessionId });
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry.context;
  }

  async set({
    tenantId,
    sessionId,
    context,
  }: {
    tenantId: string;
    sessionId: string;
    context: SessionWorkingContext;
  }): Promise<void> {
    const key = CodingAgentSessionContextMemoRepository.memoKey({ tenantId, sessionId });
    // Re-inserting moves the key to the end of the Map's insertion order, so
    // the eviction below always drops the least recently written session.
    this.entries.delete(key);
    this.entries.set(key, {
      context,
      expiresAtMs: this.now() + SESSION_CONTEXT_MEMO_TTL_SECONDS * 1000,
    });
    while (this.entries.size > IN_MEMORY_MEMO_MAX_ENTRIES) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }

  async addAttributes({
    tenantId,
    sessionId,
    declaration,
  }: {
    tenantId: string;
    sessionId: string;
    declaration: SessionAttributesDeclaration;
  }): Promise<void> {
    const key = CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId });
    const next = withDeclaration(this.declarations.get(key) ?? [], declaration);
    this.declarations.delete(key);
    this.declarations.set(key, next);
    while (this.declarations.size > IN_MEMORY_MEMO_MAX_ENTRIES) {
      const oldest = this.declarations.keys().next();
      if (oldest.done === true) break;
      this.declarations.delete(oldest.value);
    }
  }

  async addPrompt({
    tenantId,
    sessionId,
    atMs,
  }: {
    tenantId: string;
    sessionId: string;
    atMs: number;
  }): Promise<void> {
    const key = CodingAgentSessionContextMemoRepository.promptsKey({ tenantId, sessionId });
    const next = withPromptTime(this.prompts.get(key) ?? [], atMs);
    this.prompts.delete(key);
    this.prompts.set(key, next);
    while (this.prompts.size > IN_MEMORY_MEMO_MAX_ENTRIES) {
      const oldest = this.prompts.keys().next();
      if (oldest.done === true) break;
      this.prompts.delete(oldest.value);
    }
  }

  async attributesAt({
    tenantId,
    sessionId,
    atMs,
  }: {
    tenantId: string;
    sessionId: string;
    atMs: number;
  }): Promise<SessionAttributes> {
    const key = CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId });
    const prompts = CodingAgentSessionContextMemoRepository.promptsKey({ tenantId, sessionId });
    return attributesInEffectAt(
      this.declarations.get(key) ?? [],
      atMs,
      this.prompts.get(prompts) ?? [],
    );
  }
}
