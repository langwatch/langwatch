import type { CodingAgentTraceSessionRecord } from "@langwatch/coding-agent-contract";

import { CodingAgentTraceSessionRepository } from "../coding-agent-trace-session.repository.ts";
import { MemoryCodingAgentDatabase } from "./memory.coding-agent.database.ts";

/** The trace-to-session mapping, held in the process. */
export class MemoryCodingAgentTraceSessionRepository extends CodingAgentTraceSessionRepository {
  static create(memory: MemoryCodingAgentDatabase): MemoryCodingAgentTraceSessionRepository {
    return new MemoryCodingAgentTraceSessionRepository(memory);
  }

  protected constructor(private readonly memory: MemoryCodingAgentDatabase) {
    super();
  }

  async ensure(records: CodingAgentTraceSessionRecord[], _retentionDays: number): Promise<void> {
    for (const record of records) {
      this.memory.traceSessions.set(
        MemoryCodingAgentDatabase.key(record.tenantId, record.traceId),
        record,
      );
    }
  }

  async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void> {
    for (const traceId of input.traceIds) {
      this.memory.traceSessions.delete(MemoryCodingAgentDatabase.key(input.tenantId, traceId));
    }
    const kept = this.memory.sessionEvents.filter(
      (event) => event.tenantId !== input.tenantId || !input.traceIds.includes(event.traceId),
    );
    this.memory.sessionEvents.splice(0, this.memory.sessionEvents.length, ...kept);
  }

  /** A session's row is gone as soon as it is deleted here. */
  async settleSessionDeletes(): Promise<void> {}

  async sessionIdsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]> {
    const sessionIds = new Set<string>();
    for (const traceId of input.traceIds) {
      const mapped = this.memory.traceSessions.get(
        MemoryCodingAgentDatabase.key(input.tenantId, traceId),
      );
      if (mapped) sessionIds.add(mapped.sessionId);
    }
    for (const event of this.memory.sessionEvents) {
      if (event.tenantId === input.tenantId && input.traceIds.includes(event.traceId)) {
        sessionIds.add(event.sessionId);
      }
    }
    return [...sessionIds];
  }

  async findByTraceId(input: {
    tenantId: string;
    traceId: string;
  }): Promise<CodingAgentTraceSessionRecord | null> {
    if (this.memory.isRemovedTrace(input)) return null;
    return (
      this.memory.traceSessions.get(MemoryCodingAgentDatabase.key(input.tenantId, input.traceId)) ??
      null
    );
  }

  async findRecentBySessionId(input: {
    tenantId: string;
    sessionId: string;
    fromMs: number;
    toMs: number;
    limit: number;
  }): Promise<CodingAgentTraceSessionRecord[]> {
    return [...this.memory.traceSessions.values()]
      .filter(
        (record) =>
          record.tenantId === input.tenantId &&
          record.sessionId === input.sessionId &&
          record.occurredAtMs >= input.fromMs &&
          record.occurredAtMs <= input.toMs &&
          !this.memory.isRemovedTrace(record),
      )
      .toSorted((a, b) => b.occurredAtMs - a.occurredAtMs || a.traceId.localeCompare(b.traceId))
      .slice(0, input.limit);
  }
}
