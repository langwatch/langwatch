import type { AppendStore, BulkAppendContext, ProjectionStoreContext } from "@langwatch/eventing";

import type { TraceAnalyticsRollupRepository } from "../repositories/trace-analytics-rollup.repository.ts";
import type { TraceAnalyticsRollupRow } from "./trace-rollup.projection.ts";

/**
 * Thin AppendStore adapter for the trace_analytics_rollup map projection
 * (ADR-034 Phase 1). Pulls per-tenant retention off the context and stamps it
 * onto the row's `_retention_days` column, then delegates to the repository.
 */
export class TraceAnalyticsRollupStore implements AppendStore<TraceAnalyticsRollupRow> {
  readonly addsUp = true;

  private constructor(
    private readonly storage: TraceAnalyticsRollupRepository,
    private readonly defaultRetentionDays: () => number,
  ) {}

  static create(options: {
    storage: TraceAnalyticsRollupRepository;
    defaultRetentionDays: () => number;
  }): TraceAnalyticsRollupStore {
    return new TraceAnalyticsRollupStore(options.storage, options.defaultRetentionDays);
  }

  async append(record: TraceAnalyticsRollupRow, context: ProjectionStoreContext): Promise<void> {
    const retentionDays = context.retentionPolicy?.traces ?? this.defaultRetentionDays();
    await this.storage.insertRow({ row: record, retentionDays });
  }

  async bulkAppend(rows: TraceAnalyticsRollupRow[], context: BulkAppendContext): Promise<void> {
    const retentionDays = context.retentionPolicy?.traces ?? this.defaultRetentionDays();
    const { deduplicationToken } = context;
    await this.storage.insertRows({ rows, retentionDays, deduplicationToken });
  }
}
