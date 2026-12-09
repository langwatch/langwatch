import type {
  SimulationCancelRun,
  SimulationDeleteRun,
  SimulationRecordAgentInstance,
  SimulationRecordCutAtLimit,
  SimulationRefreshMetadata,
  SimulationRecordHooks,
  SimulationRecordRedTeamReport,
  SimulationFinishRun,
  SimulationMessageSnapshot,
  SimulationQueueRun,
  SimulationStartRun,
  SimulationTextMessageEnd,
  SimulationTextMessageStart,
  RecordEvaluationsCommandData,
} from "./simulation.commands.ts";
import type {
  SimulationBatchHistory,
  SimulationBatchRunData,
  SimulationBatchSummary,
  SimulationExportRun,
  SimulationAllSuitesRunData,
  SimulationExternalSetSummary,
  SimulationLastResultSummary,
  SimulationRunData,
  SimulationSetData,
} from "./simulation.ts";

/** Projects of one organization and a start-time window, epoch milliseconds. */
export type SimulationRunCountsInput = {
  projectIds: readonly string[];
  since: number;
  until: number;
};

/**
 * One project's scenario runs started in a window, for staff investigation reads (ADR-202):
 * counts only. `suites` counts the distinct scenario sets the runs belong to.
 */
export type SimulationProjectRunCount = {
  projectId: string;
  runs: number;
  suites: number;
  failedRuns: number;
};

export type SimulationProjectDateRangeInput = {
  projectId: string;
  startDate?: number;
  endDate?: number;
};

export type SimulationScenarioRunInput = {
  projectId: string;
  scenarioRunId: string;
};

/** One browser tab's live stream; a tab that names itself is registered as present. */
export type SimulationUpdateWatchInput = {
  projectId: string;
  tabKey?: string;
  tabId?: string;
  signal?: AbortSignal;
};

export type SimulationBatchHistoryInput = {
  projectId: string;
  scenarioSetId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
};

export type SimulationBatchSummaryInput = {
  projectId: string;
  batchRunId: string;
};

export type SimulationBatchRunInput = {
  projectId: string;
  scenarioSetId?: string;
  batchRunId: string;
  sinceTimestamp?: number;
};

export type SimulationScenarioSetRunsInput = {
  projectId: string;
  scenarioSetId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
  shouldIncludeMessages?: boolean;
};

export type SimulationScenarioSetInput = {
  projectId: string;
  scenarioSetId: string;
};

export type SimulationExternalSetCountInput = {
  projectId: string;
  scenarioSetId: string;
  startDate?: number;
  endDate?: number;
};

export type SimulationAllSuitesInput = {
  projectId: string;
  limit?: number;
  cursor?: string;
  startDate?: number;
  endDate?: number;
  sinceTimestamp?: number;
  shouldIncludeMessages?: boolean;
};

export type SimulationLastUpdatedInput = {
  projectId: string;
  scenarioSetId?: string;
  startDate?: number;
  endDate?: number;
};

export type SimulationLastResultSummariesInput = SimulationProjectDateRangeInput & {
  scenarioIds?: string[];
};

export type SimulationExportFilterInput = {
  projectId: string;
  scenarioSetId?: string;
  scenarioId?: string;
  startDate?: number;
  endDate?: number;
};

export type SimulationExportRunsInput = SimulationExportFilterInput & {
  limit: number;
  cursor?: string;
};

/** Shared Simulation read capability. Transports depend on this, never a repository. */
export abstract class SimulationService {
  abstract getScenarioSetsData(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationSetData[]>;
  abstract findScenarioRunData(
    input: SimulationScenarioRunInput,
  ): Promise<SimulationRunData | null>;
  /** Whether the run names a trace that was archived or deleted, so its recording stays shut. */
  abstract hasRemovedTrace(input: SimulationScenarioRunInput): Promise<boolean>;
  abstract getBatchHistoryForScenarioSet(
    input: SimulationBatchHistoryInput,
  ): Promise<SimulationBatchHistory>;
  abstract findBatchSummary(
    input: SimulationBatchSummaryInput,
  ): Promise<SimulationBatchSummary | null>;
  abstract getRunDataForBatchRun(input: SimulationBatchRunInput): Promise<SimulationBatchRunData>;
  abstract getRunDataForScenarioSet(
    input: SimulationScenarioSetRunsInput,
  ): Promise<{ runs: SimulationRunData[]; nextCursor?: string; hasMore: boolean }>;
  abstract getAllRunDataForScenarioSet(
    input: SimulationScenarioSetInput,
  ): Promise<SimulationRunData[]>;
  abstract getBatchRunCountForScenarioSet(input: SimulationExternalSetCountInput): Promise<number>;
  abstract getExternalSetSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]>;
  abstract getInternalSuiteSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]>;
  abstract getLastResultSummaries(
    input: SimulationLastResultSummariesInput,
  ): Promise<SimulationLastResultSummary[]>;
  abstract getRunDataForAllSuites(
    input: SimulationAllSuitesInput,
  ): Promise<SimulationAllSuitesRunData>;
  abstract getLastUpdatedAt(input: SimulationLastUpdatedInput): Promise<number>;
  abstract getRunIdsForSet(
    input: SimulationScenarioSetInput,
  ): Promise<{ runIds: string[]; reachedCap: boolean }>;
  abstract countRunsForExport(input: SimulationExportFilterInput): Promise<number>;
  /** The usage report's figure: scenario runs started since `since` (epoch ms). */
  abstract countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<number>;
  /** Lifetime runs across one organization's projects, in one read: they share one route. */
  abstract countOrganizationRuns(input: { projectIds: readonly string[] }): Promise<number>;
  /** Runs started in `[since, until)` per project across one organization, in one read. */
  abstract findRunCountsByProject(
    input: SimulationRunCountsInput,
  ): Promise<SimulationProjectRunCount[]>;
  abstract listRunsForExport(
    input: SimulationExportRunsInput,
  ): Promise<{ runs: SimulationExportRun[]; nextCursor?: string; hasMore: boolean }>;
  abstract queueRun(input: SimulationQueueRun): Promise<void>;
  abstract startRun(input: SimulationStartRun): Promise<void>;
  abstract messageSnapshot(input: SimulationMessageSnapshot): Promise<void>;
  abstract textMessageStart(input: SimulationTextMessageStart): Promise<void>;
  abstract textMessageEnd(input: SimulationTextMessageEnd): Promise<void>;
  abstract finishRun(input: SimulationFinishRun): Promise<void>;
  abstract recordEvaluations(input: RecordEvaluationsCommandData): Promise<void>;
  abstract cancelRun(input: SimulationCancelRun): Promise<void>;
  abstract deleteRun(input: SimulationDeleteRun): Promise<void>;
  abstract recordAgentInstance(input: SimulationRecordAgentInstance): Promise<void>;
  abstract recordCutAtLimit(input: SimulationRecordCutAtLimit): Promise<void>;
  abstract refreshMetadata(input: SimulationRefreshMetadata): Promise<void>;
  abstract recordHooks(input: SimulationRecordHooks): Promise<void>;
  abstract recordRedTeamReport(input: SimulationRecordRedTeamReport): Promise<void>;
}
