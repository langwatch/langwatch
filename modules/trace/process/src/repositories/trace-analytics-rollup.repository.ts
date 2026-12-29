import type { TraceAnalyticsRollupRow } from "../eventing/trace-rollup.projection.ts";

/** Private persistence capability for the trace_analytics_rollup projection. */
export abstract class TraceAnalyticsRollupRepository {
  abstract insertRow(input: { row: TraceAnalyticsRollupRow; retentionDays: number }): Promise<void>;

  abstract insertRows(input: {
    rows: TraceAnalyticsRollupRow[];
    retentionDays: number;
    /** Names the batch when a retry sends the same rows again: the second copy is dropped. */
    deduplicationToken?: string | undefined;
  }): Promise<void>;
}
