import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type {
  FoldProjectionStore,
  ProjectionStoreContext,
  FoldStateRead,
} from "@langwatch/eventing";

import type { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";
import { EVALUATION_ANALYTICS_PROJECTION_VERSION_LATEST } from "./evaluation-analytics-fold.projection.ts";
import {
  type EvaluationAnalyticsData,
  type EvaluationAnalyticsRow,
  EvaluationAnalyticsRowProjection,
} from "./evaluation-analytics-row.projection.ts";

/** The analytics operations the evaluation fold writes and reads back through. */
export type EvaluationAnalyticsFoldWrites = Pick<
  AnalyticsApi,
  "upsertEvaluationAnalytics" | "upsertEvaluationAnalyticsBatch" | "findEvaluationAnalytics"
>;

/** Every event the fold applies names its evaluation; a state without one folded only audits. */
function holdsEvaluation(state: EvaluationAnalyticsData): boolean {
  return state.evaluationId !== "";
}

/**
 * FoldProjectionStore adapter for slim evaluation_analytics fold (ADR-066);
 * read-back via typed columns.
 */
export class EvaluationAnalyticsStore implements FoldProjectionStore<EvaluationAnalyticsData> {
  static create(input: {
    analytics: EvaluationAnalyticsFoldWrites;
    defaultRetentionDays: () => number;
    erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">;
  }): EvaluationAnalyticsStore {
    return new EvaluationAnalyticsStore(
      input.analytics,
      input.defaultRetentionDays,
      input.erasedTraces,
    );
  }

  private readonly rowProjection = EvaluationAnalyticsRowProjection.create();

  private constructor(
    private readonly analytics: EvaluationAnalyticsFoldWrites,
    private readonly defaultRetentionDays: () => number,
    private readonly erasedTraces: Pick<EvaluationErasedTraceService, "withoutErased">,
  ) {}

  /**
   * A fold still queued when its trace was erased stores no row (ADR-217 §9), and answers the state
   * without the verdict and its label, which is what the cache in front keeps.
   */
  async store(
    state: EvaluationAnalyticsData,
    context: ProjectionStoreContext,
  ): Promise<EvaluationAnalyticsData> {
    if (!holdsEvaluation(state)) return state;
    const [kept] = await this.keptEntries([{ state, context }]);
    if (!kept) return { ...state, label: null, score: null, passed: null };
    const entry = this.toRow(state, context);
    await this.analytics.upsertEvaluationAnalytics({
      row: entry.row,
      retentionDays: entry.retentionDays,
      appliedEventIds: entry.appliedEventIds,
    });
    return state;
  }

  async storeBatch(
    entries: {
      state: EvaluationAnalyticsData;
      context: ProjectionStoreContext;
    }[],
  ): Promise<void> {
    const kept = await this.keptEntries(entries.filter(({ state }) => holdsEvaluation(state)));
    const batchRows = kept.map(({ state, context }) => this.toRow(state, context));
    if (batchRows.length === 0) return;

    await this.analytics.upsertEvaluationAnalyticsBatch(
      batchRows.map(({ row, retentionDays, appliedEventIds }) => ({
        row,
        retentionDays,
        appliedEventIds,
      })),
    );
  }

  private keptEntries(
    entries: readonly { state: EvaluationAnalyticsData; context: ProjectionStoreContext }[],
  ): Promise<{ state: EvaluationAnalyticsData; context: ProjectionStoreContext }[]> {
    return this.erasedTraces.withoutErased(entries, ({ state, context }) => ({
      tenantId: String(context.tenantId),
      traceId: state.traceId,
    }));
  }

  private toRow(
    state: EvaluationAnalyticsData,
    context: ProjectionStoreContext,
  ): {
    row: EvaluationAnalyticsRow;
    retentionDays: number;
    appliedEventIds: string[];
  } {
    return {
      row: this.rowProjection.project({
        state,
        tenantId: String(context.tenantId),
        version: EVALUATION_ANALYTICS_PROJECTION_VERSION_LATEST,
      }),
      retentionDays: context.retentionPolicy?.traces ?? this.defaultRetentionDays(),
      appliedEventIds: context.appliedEventIds ? [...context.appliedEventIds] : [],
    };
  }

  /** Read committed state with watermark (ADR-066); decode via projection version. */
  async getWithApplied(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<{
    state: EvaluationAnalyticsData | null;
    appliedEventIds: string[];
    miss?: "absent" | "undecodable";
  }> {
    const found = await this.analytics.findEvaluationAnalytics({
      tenantId: String(context.tenantId),
      evaluationId: aggregateId,
      window: context.readWindow,
    });
    if (!found) return { state: null, appliedEventIds: [], miss: "absent" };
    // Stale schema snapshot: the read-back columns didn't exist when this row
    // was written, so decoding would fabricate state. Answer as "no row" (drop
    // the watermark too, or it would suppress the events the re-fold needs) but
    // report `undecodable`, not `absent` — the row was found, so the executor
    // must not retry with an unwindowed re-read that only finds it again.
    if (found.row.version !== EVALUATION_ANALYTICS_PROJECTION_VERSION_LATEST) {
      return { state: null, appliedEventIds: [], miss: "undecodable" };
    }
    return {
      state: this.rowProjection.fromRow(found.row),
      appliedEventIds: found.appliedEventIds,
    };
  }

  /** State only; delegates to `getWithApplied` so the two paths cannot diverge. */
  async get(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<FoldStateRead<EvaluationAnalyticsData>> {
    const { state } = await this.getWithApplied(aggregateId, context);
    return state === null ? { kind: "empty" } : { kind: "folded", state };
  }
}
