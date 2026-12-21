/**
 * Copies the eval_results rows written before the question-sorted copy existed into it, one
 * ClickHouse target and source partition at a time, then marks the target filled (ADR-189).
 * @see packages/clickhouse-migrations/migrations/00148_eval_results_by_question.sql
 */

/** One ClickHouse server: the shared one, or the first organisation routed to a private one. */
export type EvalResultsFillTarget = Readonly<{ key: string; organizationId?: string }>;

/** A copy that failed says whether a smaller slice of the partition could succeed. */
export type EvalResultsFillCopy =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; error: unknown; isTooLarge: boolean }>;

export interface EvalResultsFillRepository {
  targets(): readonly EvalResultsFillTarget[];
  /** The source's partitions on the target, newest first. */
  partitions(input: { target: EvalResultsFillTarget }): Promise<readonly string[]>;
  /** Copies one hash slice of one source partition; copying it again changes nothing. */
  copy(input: {
    target: EvalResultsFillTarget;
    partition: string;
    slice: number;
    slices: number;
  }): Promise<EvalResultsFillCopy>;
  isFilled(input: { target: EvalResultsFillTarget }): Promise<boolean>;
  /** Removes from the copy every trace erased while the fill was copying it. */
  eraseDeletedTraces(input: { target: EvalResultsFillTarget }): Promise<void>;
  /** Gives the copy's rows the retention eval_results holds for them where the two differ. */
  realignRetention(input: { target: EvalResultsFillTarget }): Promise<void>;
  markFilled(input: { target: EvalResultsFillTarget }): Promise<void>;
}
