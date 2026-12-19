/** A run left scheduled or in progress, with when it last changed. */
export type StuckEvaluationRun = Readonly<{
  tenantId: string;
  evaluationId: string;
  traceId: string | null;
  status: string;
  updatedAtMs: number;
}>;

/** A place in the oldest-change-first order: runs after it sort strictly later. */
export type StuckRunCursor = Readonly<{
  updatedAtMs: number;
  tenantId: string;
  evaluationId: string;
}>;

/** One read of stuck runs, and whether every ClickHouse placement answered it. */
export type StuckRunPage = Readonly<{ runs: StuckEvaluationRun[]; everyPlacementRead: boolean }>;

/**
 * Finds runs across every tenant whose latest state is not final and has not changed since
 * `updatedBeforeMs`, oldest change first (then tenant, then evaluation), strictly after `after`
 * when given. Spec: modules/evaluation/specs/evaluation-stuck-run-sweep.feature
 */
export interface EvaluationStuckRunRepository {
  findStuck(input: {
    updatedAfterMs: number;
    updatedBeforeMs: number;
    after?: StuckRunCursor;
    limit: number;
  }): Promise<StuckRunPage>;
}
