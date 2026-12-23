import type {
  TraceCandidate,
  TraceCandidatePageInput,
  TraceCandidateRange,
  TraceCandidateSampleInput,
} from "@langwatch/trace-contract";

import { TraceCandidateRepository } from "../trace-candidate.repository.ts";
import type { MemoryTraceSpanStore } from "./memory.trace-span.store.ts";

/** Newest first, the higher id first on the same moment. */
function isNewer(a: TraceCandidate, b: TraceCandidate): number {
  return b.occurredAt - a.occurredAt || (a.traceId < b.traceId ? 1 : -1);
}

/** The candidates of a memory process: the traces its spans name, at their earliest span. */
export class MemoryTraceCandidateRepository extends TraceCandidateRepository {
  static create({ spans }: { spans: MemoryTraceSpanStore }): MemoryTraceCandidateRepository {
    return new MemoryTraceCandidateRepository(spans);
  }

  private constructor(private readonly spans: MemoryTraceSpanStore) {
    super();
  }

  async findPage({ limit, before, ...range }: TraceCandidatePageInput): Promise<TraceCandidate[]> {
    const last = before && { ...before, conversationId: null };
    return this.inRange(range)
      .filter((candidate) => !last || isNewer(last, candidate) < 0)
      .slice(0, limit);
  }

  async count(range: TraceCandidateRange): Promise<number> {
    return this.inRange(range).length;
  }

  async findSample({
    everyNth,
    limit,
    ...range
  }: TraceCandidateSampleInput): Promise<TraceCandidate[]> {
    return this.inRange(range)
      .filter((_, index) => index % everyNth === 0)
      .slice(0, limit);
  }

  private inRange({ projectId, from, to }: TraceCandidateRange): TraceCandidate[] {
    const startedAt = new Map<string, number>();
    for (const span of this.spans.findByTenants({ tenantIds: [projectId] })) {
      const known = startedAt.get(span.traceId) ?? Infinity;
      startedAt.set(span.traceId, Math.min(known, span.startTimeUnixMs));
    }
    return [...startedAt]
      .filter(([, occurredAt]) => occurredAt >= from && occurredAt < to)
      .map(([traceId, occurredAt]) => ({ traceId, occurredAt, conversationId: null }))
      .toSorted(isNewer);
  }
}
