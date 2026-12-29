/** A full day avoids treating a queued deployment backlog as abandoned work. */
export const BACKFILL_STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export interface StalledHistoricalRun {
  tenantId: string;
  scenarioRunId: string;
  scenarioId: string;
  batchRunId: string;
  scenarioSetId: string;
  status: string;
}

/** One sweep's runs, and whether every server that stores runs could be read. */
export interface StalledRunsFound {
  runs: StalledHistoricalRun[];
  everyServerRead: boolean;
}

export abstract class StalledSimulationRunRepository {
  abstract findStalledRuns(params: { now: number; thresholdMs: number }): Promise<StalledRunsFound>;
}
