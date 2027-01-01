/**
 * A project's default topic evaluation and the move from the daily topic clustering that made
 * it: the evaluator, the online evaluation's id (claimed before it is created), the last
 * backfilled trace, when the move finished, and the version every write compares (ADR-266).
 */
export type TopicDefaultEvaluationRow = Readonly<{
  projectId: string;
  evaluatorId: string;
  monitorId: string | null;
  /** Whether the evaluation under `monitorId` was created; false while only its id is claimed. */
  monitorCreated: boolean;
  /**
   * The backfill's window and last sent trace (`backfillCheckpointOf`); null before it starts, or
   * how far the removal of an unused evaluation got (`TOPIC_MOVE_REMOVING`, `TOPIC_MOVE_REMOVED`).
   */
  backfillAfter: string | null;
  movedAtMs: number | null;
  version: number;
}>;

/** The fields a new row starts with; its version starts at 0. */
export type TopicDefaultEvaluationDraft = Omit<TopicDefaultEvaluationRow, "version">;

/** A write that landed, with the row as now saved, or one another pass's write got ahead of. */
export type TopicDefaultEvaluationSave =
  | Readonly<{ saved: true; row: TopicDefaultEvaluationRow }>
  | Readonly<{ saved: false }>;

/** The `TopicDefaultEvaluation` rows, one per project. */
export interface TopicDefaultEvaluationRepository {
  find(input: { projectId: string }): Promise<TopicDefaultEvaluationRow | null>;
  /** Creates the project's row at version 0; false when a row already exists. */
  create(row: TopicDefaultEvaluationDraft): Promise<boolean>;
  /**
   * Writes the row's fields only while the saved version is still `row.version`, the one this
   * pass last read, and bumps it. Every write to the row goes here.
   */
  save(row: TopicDefaultEvaluationRow): Promise<TopicDefaultEvaluationSave>;
  /** The projects with a row, ascending by id, after `afterId`. */
  findProjectIdsPage(input: { afterId: string | null; take: number }): Promise<string[]>;
}
