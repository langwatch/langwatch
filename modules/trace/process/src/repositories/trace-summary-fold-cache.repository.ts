import type { FoldProjectionStore } from "@langwatch/eventing";
import type { TraceSummaryData } from "@langwatch/trace-contract";

/** The read side of the trace summary fold's cache, which is all a service may hold. */
export interface CachedTraceSummaryReader {
  /**
   * The summary the fold last cached, or none. It knows nothing of removals, and can hold a
   * trace with no span yet: a caller that shows it checks both.
   */
  findCachedSummary(input: { tenantId: string; traceId: string }): Promise<TraceSummaryData[]>;
}

/** The trace summary fold's read-through cache in front of its durable store (ADR-066). */
export interface TraceSummaryFoldCacheRepository extends CachedTraceSummaryReader {
  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State>;
}
