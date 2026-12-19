/** A run left scheduled or in progress, with when it last changed. */
export type StuckEvaluationRun = Readonly<{
  tenantId: string;
  evaluationId: string;
  traceId: string | null;
  status: string;
  updatedAtMs: number;
}>;

/**
 * Finds runs across every tenant whose latest state is not final and has not changed since
 * `updatedBeforeMs`. Spec: modules/evaluation/specs/evaluation-stuck-run-sweep.feature
 */
export interface EvaluationStuckRunRepository {
  findStuck(input: {
    updatedAfterMs: number;
    updatedBeforeMs: number;
    limit: number;
  }): Promise<StuckEvaluationRun[]>;
}
