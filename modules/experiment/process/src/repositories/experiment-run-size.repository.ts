export type ExperimentRunTotals = Readonly<{
  experimentId: string;
  runs: number;
  unfinishedRuns: number;
  lastRunAt: number;
  /** When an unfinished run was last written; absent when every run ended. */
  lastUnfinishedUpdateAt?: number;
}>;

/** One run by its stored targets and the window its results were written in. */
export type ExperimentRunShape = Readonly<{
  experimentId: string;
  runId: string;
  createdAt: number;
  updatedAt: number;
  targets: number;
  metadataKeys: number;
}>;

/** What one run's stored results add up to. */
export type ExperimentRunResultSize = Readonly<{
  experimentId: string;
  runId: string;
  rows: number;
  targets: number;
  evaluators: number;
  biggestCellBytes: number;
}>;

/** How many runs experiments hold and how big they are, computed by the store that keeps them. */
export abstract class ExperimentRunSizeRepository {
  abstract findTotals(input: {
    projectId: string;
    experimentIds: readonly string[];
  }): Promise<ExperimentRunTotals[]>;
  /** The newest `perExperiment` runs of each experiment, newest first. */
  abstract findNewestRuns(input: {
    projectId: string;
    experimentIds: readonly string[];
    perExperiment: number;
  }): Promise<ExperimentRunShape[]>;
  /** Result sizes of the runs named; a run that stored no result is absent. */
  abstract findResultSizes(input: {
    projectId: string;
    runs: readonly ExperimentRunShape[];
  }): Promise<ExperimentRunResultSize[]>;
}
