/**
 * A byte-budgeted thread read walks newest first and keeps traces while their stored spans fit,
 * stopping at the first that does not. The newest trace is always kept.
 * Spec: modules/trace/specs/trace-read-service.feature
 */

export type ThreadTraceRow = Readonly<{ threadId: string; traceId: string; occurredAtMs: number }>;

export function newestThreadTracesWithinBudget<T extends ThreadTraceRow>({
  traces,
  bytesOf,
  maxBytesPerThread,
}: {
  /** Newest first. */
  traces: readonly T[];
  bytesOf: ReadonlyMap<string, number>;
  maxBytesPerThread: number;
}): T[] {
  const spent = new Map<string, number>();
  return traces.filter((trace) => {
    const before = spent.get(trace.threadId);
    const total = (before ?? 0) + (bytesOf.get(trace.traceId) ?? 0);
    if (before !== undefined && total > maxBytesPerThread) {
      spent.set(trace.threadId, Number.POSITIVE_INFINITY);
      return false;
    }
    spent.set(trace.threadId, total);
    return true;
  });
}
