import {
  ExperimentRunSizeRepository,
  type ExperimentRunResultSize,
  type ExperimentRunShape,
  type ExperimentRunTotals,
} from "../experiment-run-size.repository.ts";

/** This tier keeps no run history (see MemoryExperimentRunRepository), so there is none to size. */
export class MemoryExperimentRunSizeRepository extends ExperimentRunSizeRepository {
  static create(): MemoryExperimentRunSizeRepository {
    return new MemoryExperimentRunSizeRepository();
  }

  private constructor() {
    super();
  }

  findTotals(): Promise<ExperimentRunTotals[]> {
    return Promise.resolve([]);
  }

  findNewestRuns(): Promise<ExperimentRunShape[]> {
    return Promise.resolve([]);
  }

  findResultSizes(): Promise<ExperimentRunResultSize[]> {
    return Promise.resolve([]);
  }
}
