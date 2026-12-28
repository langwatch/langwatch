import {
  TraceRemovalRepository,
  type TraceUserCount,
} from "../../features/removal/repositories/trace-removal.repository.ts";
import type { TraceRemovalRow } from "../../features/removal/rules/trace-removal.rules.ts";

/** A trace the memory twin knows: what `trace_summaries` would hold for removal's reads. */
type MemoryRemovalTrace = {
  tenantId: string;
  traceId: string;
  occurredAt: number;
  userId: string | null;
};

/** `trace_removals` and the summary reads removal needs, over seeded traces. */
export class MemoryTraceRemovalRepository extends TraceRemovalRepository {
  readonly rows: TraceRemovalRow[] = [];
  readonly traces: MemoryRemovalTrace[] = [];

  static create(): MemoryTraceRemovalRepository {
    return new MemoryTraceRemovalRepository();
  }

  seedTrace(trace: MemoryRemovalTrace): void {
    this.traces.push(trace);
  }

  async insertRows({
    rows,
  }: {
    tenantId: string;
    rows: readonly TraceRemovalRow[];
  }): Promise<void> {
    this.rows.push(...rows);
  }

  async findRows({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<TraceRemovalRow[]> {
    const wanted = new Set(traceIds);
    return this.rows.filter((row) => row.tenantId === tenantId && wanted.has(row.traceId));
  }

  async hasErasedTraces({ tenantId }: { tenantId: string }): Promise<boolean> {
    return this.rows.some((row) => row.tenantId === tenantId && row.state === "deleted");
  }

  async findErasedTraceIds({
    tenantId,
    traceIds,
    markedBy = Number.POSITIVE_INFINITY,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    markedBy?: number;
  }): Promise<Set<string>> {
    const wanted = new Set(traceIds);
    return new Set(
      this.rows
        .filter(
          (row) =>
            row.tenantId === tenantId &&
            row.state === "deleted" &&
            row.updatedAt <= markedBy &&
            wanted.has(row.traceId),
        )
        .map((row) => row.traceId),
    );
  }

  async findErasedPage({
    tenantId,
    afterTraceId,
    limit,
  }: {
    tenantId: string;
    afterTraceId: string;
    limit: number;
  }): Promise<{ traceId: string; requestId: string }[]> {
    const latest = new Map(
      this.rows
        .filter((row) => row.tenantId === tenantId && row.state === "deleted")
        .toSorted((a, b) => a.updatedAt - b.updatedAt)
        .map((row) => [row.traceId, row.requestId]),
    );
    return [...latest]
      .map(([traceId, requestId]) => ({ traceId, requestId }))
      .filter(({ traceId }) => traceId > afterTraceId)
      .toSorted((a, b) => (a.traceId < b.traceId ? -1 : 1))
      .slice(0, limit);
  }

  async findOccurredAt({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    const wanted = new Set(traceIds);
    return new Map(
      this.traces
        .filter((trace) => trace.tenantId === tenantId && wanted.has(trace.traceId))
        .map((trace) => [trace.traceId, trace.occurredAt]),
    );
  }

  /** A memory trace arrives when it starts. */
  async findFirstSeen(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<Map<string, number>> {
    return this.findOccurredAt(input);
  }

  async countByUserId({
    tenantIds,
    userId,
  }: {
    tenantIds: readonly string[];
    userId: string;
  }): Promise<TraceUserCount[]> {
    return tenantIds.flatMap((tenantId) => {
      const matches = this.traces.filter(
        (trace) => trace.tenantId === tenantId && trace.userId === userId,
      );
      if (matches.length === 0) return [];
      const times = matches.map((trace) => trace.occurredAt);
      return [
        {
          tenantId,
          count: new Set(matches.map((trace) => trace.traceId)).size,
          firstOccurredAt: Math.min(...times),
          lastOccurredAt: Math.max(...times),
        },
      ];
    });
  }

  async countTracesBetween({
    tenantId,
    fromOccurredAt,
    toOccurredAt,
    skipMarkedBy,
  }: {
    tenantId: string;
    fromOccurredAt: number;
    toOccurredAt: number;
    skipMarkedBy: readonly string[];
  }): Promise<number> {
    const skipped = new Set(
      skipMarkedBy.flatMap((requestId) => [...this.markedBy({ tenantId, requestId })]),
    );
    const inWindow = (entry: { tenantId: string; occurredAt: number }) =>
      entry.tenantId === tenantId &&
      entry.occurredAt >= fromOccurredAt &&
      entry.occurredAt <= toOccurredAt;
    const ids = [
      ...this.traces.filter(inWindow).map((trace) => trace.traceId),
      ...this.rows
        .filter(
          (row) =>
            row.tenantId === tenantId && row.state === "deleted" && row.removedAt >= fromOccurredAt,
        )
        .map((row) => row.traceId),
    ];
    return new Set(ids.filter((traceId) => !skipped.has(traceId))).size;
  }

  async findTraceIdsByUserId({
    tenantId,
    userId,
    afterTraceId,
    limit,
    requestId,
  }: {
    tenantId: string;
    userId: string;
    afterTraceId: string;
    limit: number;
    requestId: string;
  }): Promise<string[]> {
    const marked = this.markedBy({ tenantId, requestId });
    const ids = this.traces
      .filter(
        (trace) =>
          trace.tenantId === tenantId && trace.userId === userId && !marked.has(trace.traceId),
      )
      .map((trace) => trace.traceId)
      .filter((traceId) => traceId > afterTraceId);
    return [...new Set(ids)].toSorted().slice(0, limit);
  }

  private markedBy({
    tenantId,
    requestId,
  }: {
    tenantId: string;
    requestId: string | undefined;
  }): Set<string> {
    const marked = this.rows.filter(
      (row) => row.tenantId === tenantId && row.requestId === requestId && row.state === "deleted",
    );
    return new Set(marked.map((row) => row.traceId));
  }
}
