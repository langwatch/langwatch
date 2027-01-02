import type {
  AgentTestRunResult,
  AgentTestTurnResult,
  HttpAgentTestInput,
  HttpProxyResult,
} from "@langwatch/agent-contract";
import type {
  StoredErrorLeftoversPage,
  StoredErrorLeftoversQuery,
} from "@langwatch/evaluation-contract/stored-error-leftovers";
import type { ModelSaveWarning } from "@langwatch/model-provider-contract";
import { moduleApi } from "@langwatch/module";
import type { UserFullProfile, UserProfilesInput } from "@langwatch/user-contract";
import type { z } from "zod";

import type {
  ScenarioExecutionPrefetchInput,
  ScenarioExecutionPrefetchResult,
} from "./features/execution/scenario-execution.service.ts";
import type { RunActor, RunReporter } from "./features/run/run-actor.ts";
import type { ResolvedRunModels } from "./features/run/run-models.ts";
import type { RunSecretCiphertext } from "./features/run/run-parameters.ts";
import type { ScenarioEvent } from "./features/run/scenario-run-data.ts";
import type { RunEvaluators } from "./features/run/scenario-run-evaluators.ts";
import type {
  ScenarioRunExportDownload,
  ScenarioRunExportDownloadInput,
} from "./features/run/scenario-run-export.ts";
import type {
  SimulationBatchSummaryRest,
  SimulationRunListInput,
  SimulationRunListResponse,
  SimulationRunLookupInput,
  SimulationRunRestResponse,
} from "./features/simulation/simulation-run.schemas.ts";
import type {
  ComputeRunMetricsCommandData,
  SimulationQueueRun,
} from "./features/simulation/simulation.commands.ts";
import type {
  SimulationAllSuitesInput,
  SimulationBatchHistoryInput,
  SimulationBatchRunInput,
  SimulationExternalSetCountInput,
  SimulationLastResultSummariesInput,
  SimulationLastUpdatedInput,
  SimulationProjectDateRangeInput,
  SimulationProjectRunCount,
  SimulationRunCountsInput,
  SimulationScenarioRunInput,
  SimulationUpdateWatchInput,
  SimulationScenarioSetRunsInput,
} from "./features/simulation/simulation.service.ts";
import type {
  SimulationAllSuitesRunData,
  SimulationBatchHistory,
  SimulationBatchRunData,
  SimulationBatchSummary,
  SimulationExternalSetSummary,
  SimulationLastResultSummary,
  SimulationRunData,
  SimulationStreamFrame,
  SimulationSetData,
} from "./features/simulation/simulation.ts";
import type { JudgePreviewChatCompletion, JudgePreviewChatInput } from "./judge-preview-chat.ts";
import type {
  CodeScenario,
  ResultAtom,
  ResultsFilter,
  ResultsGroupBy,
  ResultsOverview,
  RunTarget,
} from "./result-atoms.ts";
import type {
  ScenarioGenerateRequest,
  ScenarioGenerateResponse,
} from "./scenario-generate.schemas.ts";
import type { ScenarioTabPresence, ScenarioTabRegistration } from "./scenario-tab-presence.ts";
import type { RunParameterValues, ScenarioParameterDefinition } from "./scenario.parameters.ts";
import type { RunConfigurationEntryResponse, ScenarioRunScheduled } from "./scenario.responses.ts";
import type { scenarioTrpcRunSchema } from "./scenario.trpc.ts";
import type {
  Scenario,
  ScenarioAuthorLabel,
  ScenarioIdInput,
  ScenarioCreateInput,
  ScenarioUpdateInput,
  ScenarioReferenceState,
  ScenarioTestSuite,
  ScenarioTestSuiteCreateInput,
  ScenarioTestSuiteIdInput,
  ScenarioTestSuiteRenameInput,
  ScenarioTestSuiteRunDefinition,
  ScenarioTestSuiteUpdateInput,
  ScenarioRunConfig,
  ScenarioLookup,
} from "./scenario.ts";
import type {
  ScenarioDuplicateInput,
  ScenarioMoveInput,
  ScenarioVersionDetail,
  ScenarioVersionInput,
  ScenarioVersionListInput,
  ScenarioVersionRestoreInput,
  ScenarioVersionSummary,
} from "./scenario.version.ts";
import type { VoiceMediaUpgrade } from "./voice/voice-media-upgrade.ts";
import type {
  VoiceRecordingStream,
  VoiceRunAudioRequest,
  VoiceRunRecordingStream,
  VoiceSessionAudioRequest,
  VoiceSessionFinishRequest,
  VoiceSessionFinishResult,
  VoiceSessionMintRequest,
  VoiceSessionMintResult,
} from "./voice/voice-session.schemas.ts";

/** A test of one of the project's agents; scenario reads the agent itself. */
export interface TestAgentRunInput {
  projectId: string;
  agentId: string;
  actor: RunActor | undefined;
}

export interface TestAgentTurnInput extends TestAgentRunInput {
  message: string;
  params?: Record<string, string | number | boolean>;
}

/** From deleted scenario.service.ts contract-service vocabulary. */
export interface CancelScenarioRunInput {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
  scenarioRunId: string;
  scenarioId: string;
}

export interface CancelScenarioBatchInput {
  projectId: string;
  scenarioSetId: string;
  batchRunId: string;
}

/** What the run's target agent declares on its own, read after the scenario's declarations. */
export type RunTargetDeclarations = {
  targetDefinitions?: readonly ScenarioParameterDefinition[];
  /** What the target is called, for a refusal that names it. */
  targetLabel?: string;
};

export type ResolveScenarioRunParametersInput = {
  projectId: string;
  scenarioId: string;
  values?: RunParameterValues;
} & RunTargetDeclarations;

export type ResolvedScenarioRunParameters = {
  parameters: RunParameterValues;
  secretParameters: RunSecretCiphertext;
  scenarioVersion: number;
};

export type ResolvedScenarioRunParametersForScenario = ResolvedScenarioRunParameters & {
  scenarioId: string;
};

/** The project values a scenario-events transport resolves before calling the app. */
export type ScenarioEventProject = {
  projectId: string;
  projectSlug: string;
};

export type ScenarioEventReportInput = ScenarioEventProject & {
  event: ScenarioEvent;
  /** The credential the door resolved, never the payload: grading reads as it sees. */
  reporter: RunReporter;
};

export type ScenarioEventReportResult = {
  success: true;
  url?: string;
};

export type ScenarioEventBrowserTabOfferInput = ScenarioEventProject & {
  tabKey: string;
  batchRunId: string;
  scenarioSetId?: string;
};

export type ScenarioEventBrowserTabOfferResult = {
  delivered: boolean;
  url: string;
};

export type ScenarioEventArchiveInput = {
  projectId: string;
  scenarioSetId?: string;
  scenarioRunId?: string;
};

export type ScenarioEventArchiveResult = {
  archived: number;
  failed: number;
  scenarioSetId?: string;
  hasMore?: boolean;
  scenarioRunId?: string;
};

/** Who a write is attributed to, and the surface they wrote it through. */
export interface ScenarioCaller {
  readonly id: string;
  readonly label: ScenarioAuthorLabel;
}

/** What one queued run needs to know about itself. */
export interface QueueSimulationRunInput {
  projectId: string;
  scenarioId: string;
  scenarioRunId: string;
  batchRunId: string;
  setId: string;
  /** Absent when the batch read no name for the scenario; the run is still queued, as on main. */
  name: string | undefined;
  /** The same union the queued command declares, so a door cannot widen it. */
  target: NonNullable<SimulationQueueRun["target"]>;
  parameters: RunParameterValues;
  secretParameters: RunSecretCiphertext;
  note: string | undefined;
  scenarioVersion: number | undefined;
  /** Who started the run. Absent when the surface names no person. */
  actor?: RunActor | undefined;
  /**
   * The models the validation prefetch resolved. Null when the run resolved
   * none, which reads back the way every run recorded before this field
   * existed reads back.
   */
  resolvedModels?: ResolvedRunModels | null;
  /** A suite run's column: the target's identity including its own overrides. */
  targetKey?: string | undefined;
  /** A suite run's target-level overrides; the suite sends them only when the target has any. */
  targetParameters?: RunParameterValues | undefined;
  /** The models the suite's plan was configured with; each is recorded only when set. */
  simulatorModel?: string | null | undefined;
  judgeModel?: string | null | undefined;
  /** The plan's judge trace wait in ms; recorded only when set, winning over the scenario's. */
  traceQuietPeriodMs?: number | null | undefined;
  traceWaitTimeoutMs?: number | null | undefined;
  /** A suite run's evaluators, its test suite's and its plan's, pinned as the suite queues it. */
  evaluators?: RunEvaluators | undefined;
  /** "Rerun and keep data": skip the agent's teardown for this one run (ADR-180). */
  keepData?: boolean | undefined;
}

/**
 * What the install-wide usage report counts here (ADR-156, section 10): the
 * scenario runs started, since `since` (epoch ms) where one is given, each
 * run at its latest version and archived runs left out.
 */
export interface ScenarioUsageCount {
  readonly runs: number;
}

/**
 * Models an in-process caller pins for one run. They count as the plan's picks: they beat the
 * scenario's and the project's, and the queued run records them. No wire input carries them.
 * A prompt target keeps its own stored model.
 */
export type ScenarioLaunchModels = Readonly<ResolvedRunModels>;

/**
 * One run of one scenario, as the tRPC `run` input names it, started by `actor` (none: nobody);
 * `models` is set only by in-process callers, never on the wire.
 */
export type ScenarioLaunchRunInput = z.infer<typeof scenarioTrpcRunSchema> &
  Readonly<{ actor: RunActor | undefined; models?: ScenarioLaunchModels | undefined }>;

/** The models a save names, against the ones the scenario has. */
export type ScenarioModelCheck = Readonly<{
  projectId: string;
  simulatorModel?: string | null;
  judgeModel?: string | null;
  /** The scenario an update changes; absent on a create. */
  saved?: Pick<Scenario, "simulatorModel" | "judgeModel">;
}>;

/** The scenario application: what every scenario door calls, and what peer
 * features such as Suite reach it by. */
export interface ScenarioApi {
  generateScenario(input: ScenarioGenerateRequest): Promise<ScenarioGenerateResponse>;
  /**
   * One call of the scenario judge on LangWatch Judge (preview): its verdict or its turn decision,
   * answered as the tool call the judge asked for. Throws when the judge may not or cannot answer.
   */
  completeJudgePreviewChat(input: JudgePreviewChatInput): Promise<JudgePreviewChatCompletion>;
  reportScenarioEvent(input: ScenarioEventReportInput): Promise<ScenarioEventReportResult>;
  offerScenarioBrowserTab(
    input: ScenarioEventBrowserTabOfferInput,
  ): Promise<ScenarioEventBrowserTabOfferResult>;
  archiveScenarioEvents(input: ScenarioEventArchiveInput): Promise<ScenarioEventArchiveResult>;
  downloadScenarioRunExport(
    input: ScenarioRunExportDownloadInput,
  ): Promise<ScenarioRunExportDownload>;
  mintVoiceSession(input: VoiceSessionMintRequest): Promise<VoiceSessionMintResult>;
  finishVoiceSession(input: VoiceSessionFinishRequest): Promise<VoiceSessionFinishResult>;
  streamVoiceSessionAudio(input: VoiceSessionAudioRequest): Promise<VoiceRecordingStream>;
  streamVoiceRunAudio(input: VoiceRunAudioRequest): Promise<VoiceRunRecordingStream>;
  testAgentTurn(input: TestAgentTurnInput): Promise<AgentTestTurnResult>;
  testAgentRun(input: TestAgentRunInput): Promise<AgentTestRunResult>;
  testHttpAgent(input: HttpAgentTestInput & { actorId: string }): Promise<HttpProxyResult>;
  list(input: { projectId: string }): Promise<Scenario[]>;
  listTestSuites(input: {
    projectId: string;
    includeArchived?: boolean;
  }): Promise<ScenarioTestSuite[]>;
  getReferenceStates(input: {
    ids: string[];
    projectId: string;
  }): Promise<ScenarioReferenceState[]>;
  getRunConfigs(input: { ids: string[]; projectId: string }): Promise<ScenarioRunConfig[]>;
  getModelChoices(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; simulatorModel: string | null; judgeModel: string | null }[]>;
  resolveRunParameters(
    input: ResolveScenarioRunParametersInput,
  ): Promise<ResolvedScenarioRunParameters>;
  resolveRunParametersForScenarios(
    input: {
      scenarios: ScenarioRunConfig[];
      values?: RunParameterValues;
    } & RunTargetDeclarations,
  ): Promise<ResolvedScenarioRunParametersForScenario[]>;
  getNamesByIds(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; name: string }[]>;
  findTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite | null>;
  /** With a `templateId`, refused with `LimitExceededError` once the Free suite cap is reached. */
  createTestSuite(input: ScenarioTestSuiteCreateInput): Promise<ScenarioTestSuite>;
  updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite>;
  getTestSuiteRunDefinition(
    input: ScenarioTestSuiteIdInput,
  ): Promise<ScenarioTestSuiteRunDefinition>;
  archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite>;
  renameTestSuite(input: ScenarioTestSuiteRenameInput): Promise<ScenarioTestSuite>;
  getInternalSuiteSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]>;

  // -- the scenarios a project defines ---------------------------------------
  /** How many scenarios the project holds. */
  count(input: { projectId: string }): Promise<number>;
  /** One live scenario. Throws `ScenarioNotFoundError` when the project holds none. */
  getById(input: ScenarioIdInput): Promise<Scenario>;
  /** The same read, archived rows included; a miss is `found: false`, not a refusal. */
  readByIdIncludingArchived(input: ScenarioIdInput): Promise<ScenarioLookup>;
  /**
   * Checks the models a save through a public door names for the first time.
   * @throws ModelShutDownError when a model's provider already shut it down.
   */
  checkModelsForSave(input: ScenarioModelCheck): Promise<ModelSaveWarning[]>;
  /**
   * `sourceTemplateId` marks a scenario a suite template apply creates: the Free scenario cap
   * skips the check and never counts it. Every other create, a copy included, counts.
   */
  create(
    input: Omit<ScenarioCreateInput, "lastUpdatedById">,
    by: ScenarioCaller,
    options?: { sourceTemplateId?: string },
  ): Promise<Scenario>;
  update(
    input: Omit<ScenarioUpdateInput, "lastUpdatedById">,
    by: ScenarioCaller,
  ): Promise<Scenario>;
  archive(input: ScenarioIdInput): Promise<Scenario>;
  batchArchive(input: {
    projectId: string;
    ids: string[];
  }): Promise<{ archived: string[]; failed: { id: string; error: string }[] }>;
  moveToTestSuite(input: ScenarioMoveInput): Promise<Scenario>;
  duplicate(
    input: Omit<ScenarioDuplicateInput, "lastUpdatedById">,
    by: ScenarioCaller,
  ): Promise<Scenario>;

  // -- version history -------------------------------------------------------
  listVersions(
    input: ScenarioVersionListInput,
  ): Promise<{ versions: ScenarioVersionSummary[]; nextCursor: number | null }>;
  getVersion(input: ScenarioVersionInput): Promise<ScenarioVersionDetail>;
  restoreVersion(
    input: Omit<ScenarioVersionRestoreInput, "actor">,
    by: ScenarioCaller,
  ): Promise<Scenario>;
  /** The people a version history names, for the author column. */
  getUserProfiles(input: UserProfilesInput): Promise<UserFullProfile[]>;

  // -- running one --------------------------------------------------------
  /** Resolves, validates and queues one run: the tRPC `run` and the scenario canary share it. */
  launchRun(input: ScenarioLaunchRunInput): Promise<ScenarioRunScheduled>;
  prefetchExecution(
    input: ScenarioExecutionPrefetchInput,
  ): Promise<ScenarioExecutionPrefetchResult>;
  /**
   * Asks the plan's run cap once, so a caller about to queue a batch is refused before any run.
   * @throws LimitExceededError (`scenarioRuns`) when the organization is past its run cap.
   */
  assertSimulationRunAllowed(input: { projectId: string }): Promise<void>;
  /** @throws ScenarioBatchStoppedError when the run's batch was stopped before it was queued. */
  queueSimulationRun(input: QueueSimulationRunInput): Promise<void>;
  /** Queues a settled simulation trace's run metrics onto simulation_processing. */
  computeRunMetrics(input: ComputeRunMetricsCommandData): Promise<void>;
  cancelJob(input: CancelScenarioRunInput): Promise<{ cancelled: boolean }>;
  cancelBatchRun(
    input: CancelScenarioBatchInput,
  ): Promise<{ cancelledCount: number; skippedCount: number }>;

  // -- reading what ran ------------------------------------------------------
  readSuiteRunData(input: {
    projectId: string;
    scenarioSetId?: string;
    limit: number;
    cursor?: string;
    startDate?: number;
    endDate?: number;
    sinceTimestamp?: number;
  }): Promise<SimulationAllSuitesRunData>;
  getScenarioSetsData(input: SimulationProjectDateRangeInput): Promise<SimulationSetData[]>;
  getLastResultSummaries(
    input: SimulationLastResultSummariesInput,
  ): Promise<SimulationLastResultSummary[]>;
  getLastUpdatedAt(input: SimulationLastUpdatedInput): Promise<number>;
  getRunDataForScenarioSet(
    input: SimulationScenarioSetRunsInput,
  ): Promise<{ runs: SimulationRunData[]; nextCursor?: string; hasMore: boolean }>;
  findScenarioRunData(input: SimulationScenarioRunInput): Promise<SimulationRunData | null>;
  /** One run by its id. Throws `not_found` when the project holds none. */
  getRunState(input: SimulationScenarioRunInput): Promise<SimulationRunData>;
  /** The public API's run listing, by batch, by set, or across every suite. */
  listSimulationRuns(input: SimulationRunListInput): Promise<SimulationRunListResponse>;
  /** One run for the public API. Throws `SimulationRunNotFoundError` when absent. */
  getSimulationRun(input: SimulationRunLookupInput): Promise<SimulationRunRestResponse>;
  /** One batch's summary for the public API. Throws `BatchRunNotFoundError` when absent. */
  getBatchSummary(input: {
    projectId: string;
    batchRunId: string;
  }): Promise<SimulationBatchSummaryRest>;
  getBatchRunCountForScenarioSet(input: SimulationExternalSetCountInput): Promise<number>;
  getBatchHistoryForScenarioSet(
    input: SimulationBatchHistoryInput,
  ): Promise<SimulationBatchHistory>;
  getRunDataForBatchRun(input: SimulationBatchRunInput): Promise<SimulationBatchRunData>;
  getExternalSetSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]>;
  getRunDataForAllSuites(input: SimulationAllSuitesInput): Promise<SimulationAllSuitesRunData>;

  // -- the live stream -------------------------------------------------------
  /** Frames published for this project's live simulation stream. */
  simulationUpdates(input: {
    projectId: string;
    signal?: AbortSignal;
  }): AsyncIterable<SimulationStreamFrame>;
  /** Registers one open browser tab, and hands back how to retire it. */
  startTabPresence(registration: ScenarioTabRegistration): Promise<ScenarioTabPresence>;
  /** Hands one Twilio media upgrade to the scenario child that registered its nonce. */
  acceptVoiceMediaUpgrade(upgrade: VoiceMediaUpgrade): void;
  /** One tab's live stream: its parked navigate first, then the project's frames. */
  watchSimulationUpdates(input: SimulationUpdateWatchInput): AsyncIterable<SimulationStreamFrame>;

  // -- the results tab -------------------------------------------------------
  getResultsOverview(input: {
    filter: ResultsFilter;
    groupBy: ResultsGroupBy;
  }): Promise<ResultsOverview>;
  getResultAtoms(input: {
    filter: ResultsFilter;
    limit: number;
    cursor?: string;
  }): Promise<{ atoms: ResultAtom[]; nextCursor?: string; hasMore: boolean }>;
  getCodeScenarios(input: {
    projectId: string;
    startDate: number;
    endDate?: number;
  }): Promise<CodeScenario[]>;
  getRunTargets(input: {
    projectId: string;
    startDate: number;
    endDate?: number;
  }): Promise<RunTarget[]>;
  getRunConfigurations(input: {
    projectId: string;
    startDate?: number;
    endDate?: number;
    limit?: number;
  }): Promise<RunConfigurationEntryResponse[]>;

  // -- the platform's own links ----------------------------------------------
  /** The platform's own address for one scenario or run, in the interface the project reads. */
  platformUrl(input: {
    projectId: string;
    projectSlug: string;
    resource: { scenarioId: string } | { scenarioRunId: string };
  }): Promise<string>;
  /** The pass/fail counts of one batch run, or null when the project holds none. */
  findBatchSummary(input: {
    projectId: string;
    batchRunId: string;
  }): Promise<SimulationBatchSummary | null>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<ScenarioUsageCount>;
  /** Runs started in `[since, until)` per project of one organization; counts only. */
  findRunCountsByProject(input: SimulationRunCountsInput): Promise<SimulationProjectRunCount[]>;
  /** Projects whose stored error texts still hold a key, with counts and why each row is kept. */
  listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage>;
}

export const ScenarioApi = moduleApi<ScenarioApi>()("scenario");
