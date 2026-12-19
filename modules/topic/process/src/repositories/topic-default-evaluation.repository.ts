/**
 * A project's default topic evaluation and the move from the daily topic clustering that made
 * it: the evaluator, the online evaluation once created, the last backfilled trace and when the
 * move finished.
 */
export type TopicDefaultEvaluationRow = Readonly<{
  projectId: string;
  evaluatorId: string;
  monitorId: string | null;
  /** `<occurredAtMs>:<traceId>` of the last backfilled trace; null before the first page. */
  backfillAfter: string | null;
  movedAtMs: number | null;
}>;

/** The `TopicDefaultEvaluation` rows, one per project. */
export interface TopicDefaultEvaluationRepository {
  find(input: { projectId: string }): Promise<TopicDefaultEvaluationRow | null>;
  /**
   * Writes the project's row whole, creating it on the first save. A write that would undo a
   * finished move or replace a saved evaluation id is dropped (`isMoveRowWriteAllowed`), so a
   * pass that lost its claim cannot overwrite the pass that took over.
   */
  save(row: TopicDefaultEvaluationRow): Promise<void>;
}
