export type ExperimentRunCount = Readonly<{
  experimentId: string;
  runs: number;
  unfinishedRuns: number;
  lastRunAt: number;
  /** The last run created by the moment asked about; 0 when there was none. */
  lastRunAtAsOf: number;
  /** When an unfinished run was last written; absent when every run ended. */
  lastUnfinishedUpdateAt?: number;
}>;

/** One run by its times, without the content it stores. */
export type ExperimentRunTimes = Readonly<{
  experimentId: string;
  runId: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  stoppedAt: number | null;
}>;

/** What one run's stored targets add up to. */
export type ExperimentRunTargetSize = Readonly<{
  runId: string;
  targets: number;
  metadataKeys: number;
  targetsBytes: number;
}>;

/** What one run's stored results add up to. */
export type ExperimentRunResultSize = Readonly<{
  runId: string;
  rows: number;
  targets: number;
  evaluators: number;
  items: number;
  itemsBytes: number;
  biggestCellBytes: number;
}>;

/** A read's rows, or that it passed its time, memory or bytes limit and answered none. */
export type ExperimentRunRead<Row> =
  | Readonly<{ capped: false; rows: readonly Row[] }>
  | Readonly<{ capped: true }>;

/** How many runs experiments hold and how big they are, computed by the store that keeps them. */
export abstract class ExperimentRunSizeRepository {
  /** The experiments named; one without runs is absent. */
  abstract findCounts(input: {
    projectId: string;
    experimentIds: readonly string[];
    asOfMs: number;
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunCount>>;
  /** The newest `perExperiment` runs of each experiment, newest first. */
  abstract findNewestRuns(input: {
    projectId: string;
    experimentIds: readonly string[];
    perExperiment: number;
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunTimes>>;
  /** Target sizes of the runs of one experiment, each at its latest write since it was picked. */
  abstract findTargetSizes(input: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunTargetSize>>;
  /** Result sizes of the runs of one experiment; a run that stored no result is absent. */
  abstract findResultSizes(input: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    timeoutMs: number;
  }): Promise<ExperimentRunRead<ExperimentRunResultSize>>;
}
