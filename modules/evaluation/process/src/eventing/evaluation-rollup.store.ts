import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AppendStore, BulkAppendContext, ProjectionStoreContext } from "@langwatch/eventing";

import type { EvaluationAnalyticsRollupRow } from "./evaluation-analytics-rollup.projection.ts";

/** The analytics writes the rollup goes through: one row, or a coalesced batch of one tenant's. */
export type EvaluationRollupWrites = Pick<
  AnalyticsApi,
  "appendEvaluationAnalyticsRollup" | "appendEvaluationAnalyticsRollupBatch"
>;

/**
 * Thin AppendStore adapter for the `evaluation_analytics_rollup` map
 * projection (ADR-034 Phase 6, mirroring `TraceAnalyticsRollupAppendStore`).
 * Stamps per-tenant retention onto the row's `_retention_days` column.
 */
export class EvaluationAnalyticsRollupStore implements AppendStore<EvaluationAnalyticsRollupRow> {
  readonly addsUp = true;

  static create(input: {
    analytics: EvaluationRollupWrites;
    defaultRetentionDays: () => number;
  }): EvaluationAnalyticsRollupStore {
    return new EvaluationAnalyticsRollupStore(input.analytics, input.defaultRetentionDays);
  }

  private constructor(
    private readonly analytics: EvaluationRollupWrites,
    private readonly defaultRetentionDays: () => number,
  ) {}

  async append(row: EvaluationAnalyticsRollupRow, context: ProjectionStoreContext): Promise<void> {
    const retentionDays = context.retentionPolicy?.traces ?? this.defaultRetentionDays();
    await this.analytics.appendEvaluationAnalyticsRollup({ row, retentionDays });
  }

  /** A coalesced batch of one tenant's rows, in one insert. */
  async bulkAppend(
    rows: EvaluationAnalyticsRollupRow[],
    context: BulkAppendContext,
  ): Promise<void> {
    const retentionDays = context.retentionPolicy?.traces ?? this.defaultRetentionDays();
    const { deduplicationToken } = context;
    await this.analytics.appendEvaluationAnalyticsRollupBatch({
      rows,
      retentionDays,
      ...(deduplicationToken !== undefined && { deduplicationToken }),
    });
  }
}
