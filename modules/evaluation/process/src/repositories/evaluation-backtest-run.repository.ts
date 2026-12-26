import type { StoredProjection } from "@langwatch/eventing";

import type {
  BacktestAnswerCount,
  EvaluationBacktestRunRow,
  EvaluationBacktestRunState,
} from "../rules/evaluation-backtest-run.rules.ts";

/** A stored run with when it last changed. */
export type StoredBacktestRun = StoredProjection<EvaluationBacktestRunState>;

/** A background backtest's run row: written by its projection, read by the page and the editor. */
export interface EvaluationBacktestRunRepository {
  /** Writes the run's whole row. */
  upsert(input: {
    projectId: string;
    run: StoredBacktestRun;
    /** The days the project keeps its traces. */
    retentionDays: number;
  }): Promise<void>;
  /** The run by its id: one, or none when the project has no such run (yet). */
  findById(input: { projectId: string; backtestId: string }): Promise<StoredBacktestRun[]>;
  /**
   * The latest run started from `sinceMs` to `untilMs` for a saved evaluation, by any member; with
   * a null `monitorId`, the member's own latest for an evaluation not saved yet. One, or none.
   */
  findLatest(input: {
    projectId: string;
    monitorId: string | null;
    userId: string;
    sinceMs: number;
    untilMs: number;
  }): Promise<StoredBacktestRun[]>;
}

/** The rows background backtests judged. A row is written claimed, then again with its verdict. */
export interface EvaluationBacktestRowRepository {
  upsertRows(input: {
    projectId: string;
    backtestId: string;
    rows: readonly EvaluationBacktestRunRow[];
    /** The days each row is kept from now. */
    retentionDaysOf: (row: EvaluationBacktestRunRow) => number;
  }): Promise<void>;
  /** The rows at positions `start` to `end`, the claimed ones too, in order. */
  findBetween(input: {
    projectId: string;
    backtestId: string;
    start: number;
    end: number;
  }): Promise<EvaluationBacktestRunRow[]>;
  /**
   * The judged rows in the order they were judged, all or the ones that disagree, without those
   * of archived or erased traces.
   */
  findJudged(input: {
    projectId: string;
    backtestId: string;
    onlyDisagreeing: boolean;
    offset: number;
    limit: number;
  }): Promise<EvaluationBacktestRunRow[]>;
  /** The ten most frequent answers among the rows `findJudged` lists, most frequent first. */
  countAnswers(input: { projectId: string; backtestId: string }): Promise<BacktestAnswerCount[]>;
  /** Deletes every row judged on these traces. */
  eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void>;
}
