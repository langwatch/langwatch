import type { TraceAnalyticsRollupRow } from "../../eventing/trace-rollup.projection.ts";
import { TraceAnalyticsRollupRepository } from "../trace-analytics-rollup.repository.ts";

/**
 * The trace_analytics_rollup twin for a process with no ClickHouse: it accepts
 * every append and keeps it in memory, so a fold that rolls up runs to
 * completion without a durable store behind it.
 */
export class MemoryTraceAnalyticsRollupRepository extends TraceAnalyticsRollupRepository {
  readonly appended: TraceAnalyticsRollupRow[] = [];
  readonly #tokens = new Set<string>();

  static create(): MemoryTraceAnalyticsRollupRepository {
    return new MemoryTraceAnalyticsRollupRepository();
  }

  async insertRow(input: { row: TraceAnalyticsRollupRow; retentionDays: number }): Promise<void> {
    this.appended.push(input.row);
  }

  async insertRows(input: {
    rows: TraceAnalyticsRollupRow[];
    retentionDays: number;
    deduplicationToken?: string | undefined;
  }): Promise<void> {
    const { deduplicationToken } = input;
    if (deduplicationToken !== undefined) {
      if (this.#tokens.has(deduplicationToken)) return;
      this.#tokens.add(deduplicationToken);
    }
    this.appended.push(...input.rows);
  }
}
