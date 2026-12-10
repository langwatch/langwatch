import type { FoldProjectionStore } from "@langwatch/eventing";
import type { SuiteRunStateData } from "@langwatch/suite-contract";

/** The store the suite-run fold reads and writes, opened once the retention default is known. */
export interface SuiteRunProcessingRepository {
  openRunStateFoldStore(input: {
    defaultRetentionDays: () => number;
  }): FoldProjectionStore<SuiteRunStateData>;
  /** One tenant's suite runs not yet finished (PENDING or IN_PROGRESS), latest state each. */
  findOpenRuns(input: { tenantId: string }): Promise<SuiteRunStateData[]>;
  /** One tenant's suite runs of these batch runs, whatever their status, latest state each. */
  findRunsOfBatches(input: {
    tenantId: string;
    batchRunIds: readonly string[];
  }): Promise<SuiteRunStateData[]>;
}
