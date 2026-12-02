import {
  ExperimentRunSizeRepository,
  type ExperimentRunCount,
  type ExperimentRunRead,
  type ExperimentRunResultSize,
  type ExperimentRunTargetSize,
  type ExperimentRunTimes,
} from "../experiment-run-size.repository.ts";

const NONE = { capped: false, rows: [] } as const;

/** This tier keeps no run history (see MemoryExperimentRunRepository), so there is none to size. */
export class MemoryExperimentRunSizeRepository extends ExperimentRunSizeRepository {
  static create(): MemoryExperimentRunSizeRepository {
    return new MemoryExperimentRunSizeRepository();
  }

  private constructor() {
    super();
  }

  findCounts(): Promise<ExperimentRunRead<ExperimentRunCount>> {
    return Promise.resolve(NONE);
  }

  findNewestRuns(): Promise<ExperimentRunRead<ExperimentRunTimes>> {
    return Promise.resolve(NONE);
  }

  findTargetSizes(): Promise<ExperimentRunRead<ExperimentRunTargetSize>> {
    return Promise.resolve(NONE);
  }

  findResultSizes(): Promise<ExperimentRunRead<ExperimentRunResultSize>> {
    return Promise.resolve(NONE);
  }
}
