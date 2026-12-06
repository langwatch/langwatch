import {
  attributesInEffectAt,
  type SessionAttributes,
  type SessionAttributesDeclaration,
  type SessionWorkingContext,
  sanitizeSessionAttributes,
  withDeclaration,
} from "@langwatch/coding-agent-contract";
import type { Cluster, Redis } from "ioredis";

import {
  CodingAgentSessionContextMemoRepository,
  SESSION_CONTEXT_MEMO_TTL_SECONDS,
} from "../session-context-memo.repository.ts";

/** The session-context memo over Redis, which owns the expiry. */
export class RedisSessionContextMemoRepository extends CodingAgentSessionContextMemoRepository {
  constructor(private readonly redis: Redis | Cluster) {
    super();
  }

  static create(redis: Redis | Cluster): RedisSessionContextMemoRepository {
    return new RedisSessionContextMemoRepository(redis);
  }

  async find({
    tenantId,
    sessionId,
  }: {
    tenantId: string;
    sessionId: string;
  }): Promise<SessionWorkingContext | null> {
    const raw = await this.redis.get(
      CodingAgentSessionContextMemoRepository.memoKey({ tenantId, sessionId }),
    );
    if (raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<SessionWorkingContext>;
      return {
        repositoryHost: str(parsed.repositoryHost),
        repositoryOwner: str(parsed.repositoryOwner),
        repositoryName: str(parsed.repositoryName),
        branch: str(parsed.branch),
      };
    } catch {
      return null;
    }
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
    await this.redis.set(
      CodingAgentSessionContextMemoRepository.memoKey({ tenantId, sessionId }),
      JSON.stringify(context),
      "EX",
      SESSION_CONTEXT_MEMO_TTL_SECONDS,
    );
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
    // Read then write: one session's records are contributed one at a time,
    // so no two declarations of the same session race here.
    const key = CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId });
    const next = withDeclaration(parseDeclarations(await this.redis.get(key)), declaration);
    await this.redis.set(key, JSON.stringify(next), "EX", SESSION_CONTEXT_MEMO_TTL_SECONDS);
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
    const raw = await this.redis.get(
      CodingAgentSessionContextMemoRepository.attributesKey({ tenantId, sessionId }),
    );
    return attributesInEffectAt(parseDeclarations(raw), atMs);
  }
}

/** The kept declarations, read totally: anything malformed is left out. */
function parseDeclarations(raw: string | null): SessionAttributesDeclaration[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry: unknown) => {
      if (entry === null || typeof entry !== "object") return [];
      const { atMs, attributes } = entry as { atMs?: unknown; attributes?: unknown };
      if (typeof atMs !== "number" || !Number.isFinite(atMs)) return [];
      return [{ atMs, attributes: sanitizeSessionAttributes(attributes) }];
    });
  } catch {
    return [];
  }
}

function str(value: string | undefined): string {
  if (value === undefined) return "";
  return String(value);
}
