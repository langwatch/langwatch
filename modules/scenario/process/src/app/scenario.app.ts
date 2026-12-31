import {
  AgentApi,
  MAX_CALL_TIMEOUT_MS,
  type AgentTestRunResult,
  type AgentTestTurnResult,
  type HttpAgentTestInput,
  type HttpProxyResult,
} from "@langwatch/agent-contract";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import type {
  StoredErrorLeftoversPage,
  StoredErrorLeftoversQuery,
} from "@langwatch/evaluation-contract/stored-error-leftovers";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { EventingCommands, OwnEventStore } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import {
  DEFAULT_MODEL,
  ModelProviderApi,
  type ModelSaveWarning,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { PresenceApi } from "@langwatch/presence-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import {
  DEFAULT_SET_ID,
  ScenarioEventType,
  type RunConfigurationEntryResponse,
  startScenarioTabPresence,
  ScenarioApi,
  type VoiceRecordingStream,
  type VoiceRunAudioRequest,
  type VoiceRunRecordingStream,
  type VoiceSessionAudioRequest,
  type VoiceSessionFinishRequest,
  type VoiceSessionFinishResult,
  type VoiceSessionMintRequest,
  type VoiceSessionMintResult,
  type CancelScenarioBatchInput,
  type CancelScenarioRunInput,
  type ComputeRunMetricsCommandData,
  type CodeScenario,
  type ResolveScenarioRunParametersInput,
  type ResolvedScenarioRunParameters,
  type ResolvedScenarioRunParametersForScenario,
  type RunTargetDeclarations,
  type ScenarioReferenceState,
  type ResultAtom,
  type ResultsFilter,
  type ResultsGroupBy,
  type ResultsOverview,
  type RunParameterValues,
  type RunTarget,
  type Scenario,
  type ScenarioLookup,
  type ScenarioAuthorLabel,
  type ScenarioCaller,
  type ScenarioCreateInput,
  type ScenarioDuplicateInput,
  type ScenarioExecutionPrefetchInput,
  type ScenarioExecutionPrefetchResult,
  type ScenarioEventArchiveInput,
  type ScenarioEventArchiveResult,
  type ScenarioEventBrowserTabOfferInput,
  type ScenarioEventBrowserTabOfferResult,
  type ScenarioEventReportInput,
  type ScenarioEventReportResult,
  type ScenarioIdInput,
  type ScenarioMoveInput,
  type ScenarioRunConfig,
  type JudgePreviewChatCompletion,
  type JudgePreviewChatInput,
  type ScenarioGenerateRequest,
  type ScenarioGenerateResponse,
  type ScenarioRunExportDownload,
  type ScenarioRunExportDownloadInput,
  type ScenarioTestSuite,
  type ScenarioTestSuiteCreateInput,
  type ScenarioTestSuiteIdInput,
  type ScenarioTestSuiteRenameInput,
  type ScenarioTestSuiteRunDefinition,
  type ScenarioTestSuiteUpdateInput,
  type ScenarioTabPresence,
  type ScenarioTabRegistration,
  type ScenarioTabRegistry,
  type ScenarioUpdateInput,
  type ScenarioVersionDetail,
  type ScenarioVersionInput,
  type ScenarioVersionListInput,
  type ScenarioVersionRestoreInput,
  type ScenarioVersionSummary,
  type SimulationAllSuitesInput,
  type SimulationAllSuitesRunData,
  type SimulationBatchHistory,
  type SimulationBatchHistoryInput,
  type SimulationBatchRunData,
  type SimulationBatchRunInput,
  type SimulationExternalSetCountInput,
  type SimulationExternalSetSummary,
  type SimulationLastResultSummariesInput,
  type SimulationLastResultSummary,
  type SimulationLastUpdatedInput,
  type SimulationProjectDateRangeInput,
  type SimulationBatchSummary,
  type QueueSimulationRunInput,
  type ScenarioLaunchRunInput,
  type ScenarioRunScheduled,
  type SimulationRunData,
  type SimulationScenarioRunInput,
  type SimulationUpdateWatchInput,
  type VoiceMediaUpgrade,
  type SimulationBatchSummaryRest,
  type SimulationRunListInput,
  type SimulationRunListResponse,
  type SimulationRunLookupInput,
  type SimulationRunRestResponse,
  type SimulationScenarioSetRunsInput,
  type ScenarioUsageCount,
  type SimulationProjectRunCount,
  type SimulationRunCountsInput,
  type SimulationService as SimulationServiceContract,
  type SimulationSetData,
  withActor,
  withNote,
  withPlanModels,
  withResolvedModels,
  type SimulationStreamFrame,
  type ChildProcessJobData,
  type ScenarioExecutionJob,
  type ScenarioUnsuccessfulExecutionInput,
  type ScenarioExecutionResult,
  type TestAgentRunInput,
  type TestAgentTurnInput,
  type AgentTestTurnAnswer,
  type AgentTestTurnJob,
  type ScenarioLogContext,
  type TakenPendingNavigate,
  isVoiceTunnelEnabled,
  ScenarioBatchStoppedError,
  scenarioConfig,
  type ScenarioServerConfig,
  type ScenarioModelCheck,
} from "@langwatch/scenario-contract";
import { SecretApi } from "@langwatch/secret-contract";
import { credentialsSecret, nlpInternalSecret, sessionSecret } from "@langwatch/secrets";
/**
 * The scenario feature's application: what all of its doors call.
 */
import { nowInstant, toDate, type Instant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi, type UserFullProfile, type UserProfilesInput } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { ScenarioChannels } from "../channels/scenario.channels.ts";
import {
  buildScenarioLifecyclePipeline,
  type ScenarioLifecyclePipeline,
} from "../eventing/scenario-lifecycle.pipeline.ts";
import type { ScenarioTraceErasurePipeline } from "../eventing/scenario-trace-erasure.pipeline.ts";
import {
  SimulationProcessingRuntimeAdapter,
  type SimulationPipelineSetup,
} from "../eventing/simulation-processing-runtime.pipeline.ts";
import type { SimulationProcessingPipelineDefinition } from "../eventing/simulation-processing.pipeline.ts";
import { JudgePreviewAvailabilityService } from "../features/judge-preview/services/judge-preview-availability.service.ts";
import { JudgePreviewChatService } from "../features/judge-preview/services/judge-preview-chat.service.ts";
import { ScenarioConnectorTargetService } from "../features/prefetch/services/scenario-connector-target.service.ts";
import { ScenarioExecutionPrefetcherService } from "../features/prefetch/services/scenario-execution-prefetcher.service.ts";
import { ScenarioRunExportDownloadService } from "../features/run-export/services/scenario-run-export-download.service.ts";
import { ScenarioRunExportService } from "../features/run-export/services/scenario-run-export.service.ts";
import { SimulationCommandDispatcherService } from "../features/simulation/services/simulation-command-dispatcher.service.ts";
import { SimulationRunViewService } from "../features/simulation/services/simulation-run-view.service.ts";
import { SimulationUpdateStreamService } from "../features/simulation/services/simulation-update-stream.service.ts";
import { SimulationService } from "../features/simulation/services/simulation.service.ts";
import { ScenarioVoiceTargetService } from "../features/voice/services/scenario-voice-target.service.ts";
import { VoiceMediaDoorService } from "../features/voice/services/voice-media-door.service.ts";
import { VoiceNonceRegistryService } from "../features/voice/services/voice-nonce-registry.service.ts";
import { VoicePublicUrlService } from "../features/voice/services/voice-public-url.service.ts";
import { VoiceSessionService } from "../features/voice/services/voice-session.service.ts";
import type { ScenarioBatchStopRepository } from "../repositories/scenario-batch-stop.repository.ts";
import type { ScenarioRepositories } from "../repositories/scenario.repositories.ts";
import { isCountedScenarioSet } from "../rules/scenario-set-cap.rules.ts";
import { AgentTestService } from "../services/agent-test.service.ts";
import { ConnectedTargetService } from "../services/connected-target.service.ts";
import { HttpAgentTestService } from "../services/http-agent-test.service.ts";
import { ResultAtomsService } from "../services/result-atoms.service.ts";
import { RunConfigurationsService } from "../services/run-configurations.service.ts";
import { ScenarioCreationCapService } from "../services/scenario-creation-cap.service.ts";
import { ScenarioEventService } from "../services/scenario-event.service.ts";
import type { ExecutionJobData } from "../services/scenario-execution-pool.service.ts";
import { ScenarioExecutorService } from "../services/scenario-executor.service.ts";
import { ScenarioFailureHandlerService } from "../services/scenario-failure-handler.service.ts";
import { ScenarioGenerateBoundsService } from "../services/scenario-generate-bounds.service.ts";
import { ScenarioGenerationService } from "../services/scenario-generation.service.ts";
import { ScenarioPlatformLinkService } from "../services/scenario-platform-link.service.ts";
import { ScenarioRunAttachmentsService } from "../services/scenario-run-attachments.service.ts";
import { ScenarioRunLaunchService } from "../services/scenario-run-launch.service.ts";
import { ScenarioTabRegistryService } from "../services/scenario-tab-registry.service.ts";
import { ScenarioTraceErasureService } from "../services/scenario-trace-erasure.service.ts";
import { ScenarioService } from "../services/scenario.service.ts";
import { SimulationStoredErrorRedactionService } from "../services/simulation-stored-error-redaction.service.ts";

const lifecycleLogger = createLogger("langwatch:scenario:lifecycle");

const SCENARIO_KSUID_RESOURCE = "scenario";

/** The folder id's resource (`KSUID_RESOURCES.SCENARIO_TEST_SUITE`); `suite_` is persisted. */
const SCENARIO_TEST_SUITE_KSUID_RESOURCE = "suite";

/** What the process composes this feature's application from. */
interface ScenarioAppDependencies {
  /** Scenario's part of a GDPR erasure (ADR-217): its own pipeline and subscriber. */
  traceErasure: ScenarioTraceErasureService;
  /** Stored run errors that still hold a key. */
  storedErrors: Pick<SimulationStoredErrorRedactionService, "listLeftovers">;
  agentTesting: AgentTestService;
  /** One HTTP agent call from its editor, run by the workflow engine and traced. */
  httpAgentTesting: HttpAgentTestService;
  scenarios: ScenarioService;
  /** The cloud Free caps on scenarios and scenario runs. */
  creationCaps: ScenarioCreationCapService;
  simulations: SimulationServiceContract;
  /** Validates a run against its target before anything is queued. */
  prefetcher: ScenarioExecutionPrefetcherService;
  /** Closes a run that can no longer finish on its own. */
  failures: ScenarioFailureHandlerService;
  scenarioTabs: ScenarioTabRegistry;
  users: UserApi;
  /** The onboarding variant a created scenario records, for its milestone. */
  projects: Pick<ProjectApi, "resolveOrgAdmin" | "listIdsByOrganization">;
  /** The project's `simulation_updated` frames. */
  updates: SimulationUpdateStreamService;
  /** Reads results as atoms and folds them into the Results tab's views. */
  resultAtoms: ResultAtomsService;
  /** The run dialog's configuration history. */
  runConfigurations: RunConfigurationsService;
  /** The author-assist door's tier-effective generation window. */
  generateBounds: ScenarioGenerateBoundsService;
  generation: ScenarioGenerationService;
  /** The scenario judge's calls when its model is LangWatch Judge (preview). */
  judgePreviewChat: JudgePreviewChatService;
  runExportDownloads: ScenarioRunExportDownloadService;
  events: ScenarioEventService;
  connectedTargets: ConnectedTargetService;
  /** What a run's target agent declares, read before its parameters resolve. */
  targetAgents: Pick<AgentApi, "getReferenceStates">;
  /** Checks the judge and simulator models a public door saves. */
  modelProviders: Pick<ModelProviderApi, "checkModelsForSave">;
  /** The platform's own links, in the interface the project's release flag names. */
  platformLinks: ScenarioPlatformLinkService;
  /** The runs and batches a simulation produced, as the run drawer and the public API read them. */
  runViews: SimulationRunViewService;
  /** "Talk to it": browser voice sessions and their recordings. */
  voiceSessions: VoiceSessionService;
  /** The batches a stop reached, written first and read before each run is queued. */
  batchStops: ScenarioBatchStopRepository;
  /** The worker's media door: hands a Twilio upgrade to the child that owns the call. */
  voiceMedia: VoiceMediaDoorService;
}

/** The peer APIs this feature reads directly. */
const scenarioAppDependencyTokens = {
  agents: AgentApi,
  users: UserApi,
  /** The project→organization hop the author-assist's window resolves through. */
  projects: ProjectApi,
  /** The plan the author-assist's generation window resolves through. */
  plans: EntitlementApi,
  modelProviders: ModelProviderApi,
  presence: PresenceApi,
  auditLog: AuditLogApi,
  traces: TraceApi,
  /** The platform default a simulation run row is stamped with, read per write. */
  retention: DataRetentionApi,
  /** The saved evaluators a run its test suite grades is scored with (cut S2, R-A option 1). */
  evaluators: EvaluatorApi,
  /** Runs and reports the evaluators a finished run is graded with. */
  evaluations: EvaluationApi,
  /** A run's prompt, secret and workflow targets, resolved before its child starts. */
  prompts: PromptApi,
  secrets: SecretApi,
  workflows: WorkflowApi,
  /** Which testing interface a project reads, for the links this module hands out. */
  featureFlags: FeatureFlagApi,
  /** The voice doors' conditional permission probe (#8021). */
  authz: AuthzApi,
  /** The project's ElevenLabs key, read server-side for voice sessions. */
  gateway: GatewayApi,
  /** The code-agent run's sandbox key, minted per project as main's prefetcher did. */
  apiKeys: ApiKeyApi,
  /** LangWatch Judge (preview): the routed judge a scenario judge's calls are answered by. */
  judges: InstantEvalJudgeApi,
};

export class ScenarioModule implements ScenarioApi {
  static readonly contract = ScenarioApi;
  static readonly dependencies = scenarioAppDependencyTokens;
  static readonly config = scenarioConfig;
  /** Main's voice-session signing key: CREDENTIALS_SECRET, else NEXTAUTH_SECRET. */
  static readonly secrets = {
    voiceSessionSigning: credentialsSecret,
    voiceSessionSigningFallback: sessionSecret,
    /** The engine hop's shared credential (ADR-132), read by the child channels' live tier. */
    nlpInternal: nlpInternalSecret,
  } as const;

  static async create(
    setup: FeatureSetup<
      typeof scenarioAppDependencyTokens,
      ScenarioServerConfig,
      ScenarioRepositories,
      ScenarioChannels
    >,
  ): Promise<ScenarioModule> {
    const { secrets, repositories } = setup;
    const { publicBaseUrl, nlpServiceUrl } = setup.config;
    const signingSecret = await secrets.into(
      ScenarioModule.secrets.voiceSessionSigning,
      (credentials) =>
        secrets.into(
          ScenarioModule.secrets.voiceSessionSigningFallback,
          (session) => credentials ?? session,
        ),
    );
    // Worker only, before any voice child spawns (Alex, 2026-09-28); the first voice run opens it.
    const voice = VoicePublicUrlService.create().forRole({
      role: setup.role,
      configuredUrl: setup.config.voicePublicBaseUrl,
      tunnelEnabled: isVoiceTunnelEnabled(setup.config),
      workerOnly: setup.config.voiceWorkerOnly,
      port: setup.config.rawSocketPort,
    });
    if (setup.role === "worker") {
      setup.resources.own("scenario voice public URL", () => voice.close());
    }
    const simulationCommands = SimulationCommandDispatcherService.create();
    const ids = { next: () => generate(SCENARIO_KSUID_RESOURCE).toString() };
    const testSuiteIds = { next: () => generate(SCENARIO_TEST_SUITE_KSUID_RESOURCE).toString() };
    const clock = { now: nowInstant };
    // The live repository seals and opens run secrets; the memory twin holds them in plaintext.
    const runSecretSeal = repositories.scenarios;
    const simulations = SimulationService.create(repositories.simulations, simulationCommands);
    const scenarios = ScenarioService.create({
      repository: repositories.scenarios,
      simulations,
      ids,
      testSuiteIds,
      clock,
    });
    const creationCaps = ScenarioCreationCapService.create({
      plans: setup.dependencies.plans,
      projects: setup.dependencies.projects,
      scenarios: repositories.scenarios,
    });
    const generateBounds = ScenarioGenerateBoundsService.create({
      entitlement: setup.dependencies.plans,
      projects: setup.dependencies.projects,
      rateLimiter: repositories.rateLimits,
    });
    const exports = ScenarioRunExportService.create(simulations);
    const scenarioTabs = ScenarioTabRegistryService.create({
      store: setup.repositories.tabs,
      clock,
    });
    const { dependencies: peers, config } = setup;
    const prefetchConfig = {
      langwatchEndpoint: config.langwatchEndpoint ?? "",
      nlpServiceUrl: nlpServiceUrl ?? "",
      legacyDefaultModel: config.defaultModel ?? DEFAULT_MODEL,
      publicBaseUrl,
    };
    const broadcast = setup.dependencies.presence;
    const voiceNonces = VoiceNonceRegistryService.create({ nonces: repositories.voiceNonces });
    const cancellations = repositories.cancellations;
    const platformLinks = ScenarioPlatformLinkService.create({
      featureFlags: setup.dependencies.featureFlags,
      projects: setup.dependencies.projects,
      publicBaseUrl,
    });

    const childHost = { voicePublicUrl: voice.acquire, nlpServiceUrl };
    const judgePreviewAvailability = JudgePreviewAvailabilityService.create({
      featureFlags: peers.featureFlags,
      projects: peers.projects,
      judges: peers.judges,
      isSaas: config.isSaas,
    });

    return new ScenarioModule({
      traceErasure: ScenarioTraceErasureService.create({
        rows: repositories.simulations,
        retention: {
          resolve: (tenantId) =>
            setup.dependencies.retention.getResolvedForProject({ projectId: tenantId }),
        },
      }),
      storedErrors: SimulationStoredErrorRedactionService.create({
        storedErrors: repositories.storedErrors,
        traces: peers.traces,
      }),
      agentTesting: AgentTestService.create({
        agents: peers.agents,
        projects: peers.projects,
        apiKeys: peers.apiKeys,
        workflows: peers.workflows,
        prompts: peers.prompts,
        secrets: peers.secrets,
        modelProviders: peers.modelProviders,
        simulations,
        config: prefetchConfig,
        turns: setup.channels.agentTestTurns,
        nlpTimeouts: {
          ...config.nlpTimeouts,
          engineCodeBlockTimeoutSeconds: Number(setup.config.nlpCodeBlockTimeoutSeconds),
        },
        maxCallTimeoutMs: MAX_CALL_TIMEOUT_MS,
      }),
      connectedTargets: ConnectedTargetService.create(setup.dependencies.agents),
      targetAgents: setup.dependencies.agents,
      httpAgentTesting: HttpAgentTestService.create({
        workflows: peers.workflows,
        traces: peers.traces,
        agents: peers.agents,
        secrets: peers.secrets,
      }),
      projects: peers.projects,
      scenarios,
      simulations,
      batchStops: repositories.batchStops,
      prefetcher: ScenarioExecutionPrefetcherService.create({
        runSecretSeal,
        config: prefetchConfig,
        scenarios,
        prompts: peers.prompts,
        agents: peers.agents,
        workflows: peers.workflows,
        projects: peers.projects,
        modelProviders: peers.modelProviders,
        secrets: peers.secrets,
        traces: peers.traces,
        apiKeys: peers.apiKeys,
        judgePreviewAvailability,
        voiceTargets: ScenarioVoiceTargetService.create({
          agents: peers.agents,
          modelProviders: peers.modelProviders,
          gateway: peers.gateway,
          voiceCallMaxSeconds: config.voiceCallMaxSeconds,
        }),
        connectorTargets: ScenarioConnectorTargetService.create({
          agents: peers.agents,
          secrets: peers.secrets,
          featureFlags: peers.featureFlags,
          projects: peers.projects,
        }),
      }),
      failures: ScenarioFailureHandlerService.create({ agents: peers.agents, simulations }),
      scenarioTabs,
      users: setup.dependencies.users,
      updates: SimulationUpdateStreamService.create({ emitters: peers.presence, scenarioTabs }),
      resultAtoms: ResultAtomsService.create(repositories.resultAtoms, repositories.scenarios),
      runConfigurations: RunConfigurationsService.create(
        repositories.runConfigurations,
        repositories.scenarios,
      ),
      generateBounds,
      generation: ScenarioGenerationService.create({
        bounds: generateBounds,
        modelProviders: setup.dependencies.modelProviders,
        timeoutMs: setup.config.generateTimeoutMs,
      }),
      modelProviders: peers.modelProviders,
      judgePreviewChat: JudgePreviewChatService.create({
        judges: peers.judges,
        availability: judgePreviewAvailability,
        ids,
        clock,
      }),
      runExportDownloads: ScenarioRunExportDownloadService.create({
        auditLog: setup.dependencies.auditLog,
        exports,
        presence: setup.dependencies.presence,
      }),
      creationCaps,
      events: ScenarioEventService.create({
        simulations,
        scenarioTabs,
        broadcast,
        traces: setup.dependencies.traces,
        entitlement: setup.dependencies.plans,
        projects: setup.dependencies.projects,
        creationCaps,
      }),
      platformLinks,
      runViews: SimulationRunViewService.create({ simulations, platformLinks }),
      voiceMedia: VoiceMediaDoorService.create({ nonces: voiceNonces }),
      voiceSessions: VoiceSessionService.compose({
        peers: setup.dependencies,
        scenarios,
        simulations,
        runCap: creationCaps,
        signingSecret,
        voicePublicBaseUrl: config.voicePublicBaseUrl,
        voiceCallMaxSeconds: config.voiceCallMaxSeconds,
        allowLoopbackVoiceProviders: config.allowLoopbackVoiceProviders,
        recordings: setup.channels.recordings,
      }),
      lifecycle: buildScenarioLifecyclePipeline(),
      simulationCommands,
      simulationProcessing: SimulationProcessingRuntimeAdapter.create({
        pool: {
          slotBudget: config.slotBudget,
          consumed: config.consumedResourceClasses,
          voiceRunsMaxConcurrent: config.voiceRunsMaxConcurrent,
        },
        runs: setup.repositories.simulationRunProcessing,
        cancellations,
        traces: setup.dependencies.traces,
        retention: setup.dependencies.retention,
        commands: simulationCommands,
        simulations,
        snapshotUpdates: {
          broadcastUpdate: ({ tenantId, payload }) =>
            broadcast.publishProjectEvent({
              projectId: tenantId,
              channel: "simulation_updated",
              event: payload,
            }),
        },
        grading: {
          scenarios: { getById: (input) => scenarios.getById(input) },
          suites: ScenarioRunAttachmentsService.create({
            scenarios,
            evaluators: setup.dependencies.evaluators,
          }),
          evaluations: {
            runEvaluator: (input) => setup.dependencies.evaluations.runEvaluator(input),
            reportEvaluation: (data) => setup.dependencies.evaluations.reportEvaluation(data),
          },
        },
        milestones: { projects: setup.dependencies.projects },
        executor: ScenarioExecutorService.create({
          voiceNonces,
          children: { node: setup.channels.nodeChildren, go: setup.channels.goChildren },
          peers: setup.dependencies,
          scenarios,
          simulations,
          runSecretSeal,
          cancellations,
          cancellationSubscriptions: cancellations,
          batchStops: repositories.batchStops,
          config: setup.config,
          host: childHost,
          judgePreviewAvailability,
        }),
      }),
    });
  }

  #dependencies: ScenarioAppDependencies;
  readonly #lifecycle: ScenarioLifecyclePipeline;
  #lifecycleCommands: EventingCommands<ScenarioLifecyclePipeline> | undefined;
  readonly #simulationCommands: SimulationCommandDispatcherService;
  readonly #simulationProcessing: SimulationProcessingRuntimeAdapter;
  readonly #runLaunch: ScenarioRunLaunchService;

  private constructor(
    dependencies: ScenarioAppDependencies & {
      lifecycle: ScenarioLifecyclePipeline;
      simulationCommands: SimulationCommandDispatcherService;
      simulationProcessing: SimulationProcessingRuntimeAdapter;
    },
  ) {
    const { lifecycle, simulationCommands, simulationProcessing, ...rest } = dependencies;
    this.#lifecycle = lifecycle;
    this.#simulationCommands = simulationCommands;
    this.#simulationProcessing = simulationProcessing;
    this.#dependencies = rest;
    this.#runLaunch = ScenarioRunLaunchService.create({ steps: this, agents: rest.targetAgents });
  }

  testAgentTurn(input: TestAgentTurnInput): Promise<AgentTestTurnResult> {
    return this.#dependencies.agentTesting.testTurn(input);
  }

  generateScenario(input: ScenarioGenerateRequest): Promise<ScenarioGenerateResponse> {
    return this.#dependencies.generation.generate(input);
  }

  completeJudgePreviewChat(input: JudgePreviewChatInput): Promise<JudgePreviewChatCompletion> {
    return this.#dependencies.judgePreviewChat.complete(input);
  }

  mintVoiceSession(input: VoiceSessionMintRequest): Promise<VoiceSessionMintResult> {
    return this.#dependencies.voiceSessions.mint(input);
  }

  finishVoiceSession(input: VoiceSessionFinishRequest): Promise<VoiceSessionFinishResult> {
    return this.#dependencies.voiceSessions.finish(input);
  }

  streamVoiceSessionAudio(input: VoiceSessionAudioRequest): Promise<VoiceRecordingStream> {
    return this.#dependencies.voiceSessions.streamSessionAudio(input);
  }

  streamVoiceRunAudio(input: VoiceRunAudioRequest): Promise<VoiceRunRecordingStream> {
    return this.#dependencies.voiceSessions.streamRunAudio(input);
  }

  downloadScenarioRunExport(
    input: ScenarioRunExportDownloadInput,
  ): Promise<ScenarioRunExportDownload> {
    return this.#dependencies.runExportDownloads.download(input);
  }

  async reportScenarioEvent(input: ScenarioEventReportInput): Promise<ScenarioEventReportResult> {
    const reported = await this.#dependencies.events.report(input);
    if (reported.scenarioSetId === null) return { success: true };
    if (input.event.type === ScenarioEventType.RUN_STARTED) {
      this.reportSimulationSetCreated({
        projectId: input.projectId,
        scenarioSetId: reported.scenarioSetId,
      });
    }

    return {
      success: true,
      url: await this.#dependencies.platformLinks.scenarioSetUrl({
        projectId: input.projectId,
        projectSlug: input.projectSlug,
        scenarioSetId: reported.scenarioSetId,
      }),
    };
  }

  async offerScenarioBrowserTab(
    input: ScenarioEventBrowserTabOfferInput,
  ): Promise<ScenarioEventBrowserTabOfferResult> {
    return this.#dependencies.events.offerBrowserTab({
      ...input,
      url: await this.#dependencies.platformLinks.batchRunUrl({
        projectId: input.projectId,
        projectSlug: input.projectSlug,
        scenarioSetId: input.scenarioSetId || DEFAULT_SET_ID,
        batchRunId: input.batchRunId,
      }),
    });
  }

  archiveScenarioEvents(input: ScenarioEventArchiveInput): Promise<ScenarioEventArchiveResult> {
    return this.#dependencies.events.archive(input);
  }

  testAgentRun(input: TestAgentRunInput): Promise<AgentTestRunResult> {
    return this.#dependencies.agentTesting.testRun(input);
  }

  testHttpAgent(input: HttpAgentTestInput & { actorId: string }): Promise<HttpProxyResult> {
    return this.#dependencies.httpAgentTesting.execute(input);
  }

  /**
   * The author a versioned write is recorded under, in one place: two doors
   * used to build this literal themselves, letting a version name the wrong
   * author. tRPC always names "user"; REST reads "cli" or "api" from the header.
   */
  private authorFor(by: ScenarioCaller): { userId: string; label: ScenarioAuthorLabel } {
    return { userId: by.id, label: by.label };
  }

  // -- the test case itself --------------------------------------------------

  /** Every non-archived scenario in the project. */
  list(input: { projectId: string }): Promise<Scenario[]> {
    return this.#dependencies.scenarios.list(input);
  }

  listTestSuites(input: {
    projectId: string;
    includeArchived?: boolean;
  }): Promise<ScenarioTestSuite[]> {
    return this.#dependencies.scenarios.listTestSuites(input);
  }

  getReferenceStates(input: {
    ids: string[];
    projectId: string;
  }): Promise<ScenarioReferenceState[]> {
    return this.#dependencies.scenarios.getReferenceStates(input);
  }

  getRunConfigs(input: { ids: string[]; projectId: string }): Promise<ScenarioRunConfig[]> {
    return this.#dependencies.scenarios.getRunConfigs(input);
  }

  getModelChoices(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; simulatorModel: string | null; judgeModel: string | null }[]> {
    return this.#dependencies.scenarios.getModelChoices(input);
  }

  resolveRunParametersForScenarios(
    input: {
      scenarios: ScenarioRunConfig[];
      values?: RunParameterValues;
    } & RunTargetDeclarations,
  ): Promise<ResolvedScenarioRunParametersForScenario[]> {
    return this.#dependencies.scenarios.resolveRunParametersForScenarios(input);
  }

  getNamesByIds(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ id: string; name: string }[]> {
    return this.#dependencies.scenarios.getNamesByIds(input);
  }

  findTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite | null> {
    return this.#dependencies.scenarios.findTestSuite(input);
  }

  /** A suite a template apply makes passes the Free suite cap before anything is written. */
  async createTestSuite(input: ScenarioTestSuiteCreateInput): Promise<ScenarioTestSuite> {
    const cap = await this.#dependencies.creationCaps.testSuiteCreationCap({
      projectId: input.projectId,
      templateId: input.templateId,
    });
    return this.#dependencies.scenarios.createTestSuite(
      input,
      cap.kind === "capped" ? cap.cap : undefined,
    );
  }

  updateTestSuite(input: ScenarioTestSuiteUpdateInput): Promise<ScenarioTestSuite> {
    return this.#dependencies.scenarios.updateTestSuite(input);
  }

  getTestSuiteRunDefinition(
    input: ScenarioTestSuiteIdInput,
  ): Promise<ScenarioTestSuiteRunDefinition> {
    return this.#dependencies.scenarios.getTestSuiteRunDefinition(input);
  }

  archiveTestSuite(input: ScenarioTestSuiteIdInput): Promise<ScenarioTestSuite> {
    return this.#dependencies.scenarios.archiveTestSuite(input);
  }

  renameTestSuite(input: ScenarioTestSuiteRenameInput): Promise<ScenarioTestSuite> {
    return this.#dependencies.scenarios.renameTestSuite(input);
  }

  getInternalSuiteSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]> {
    return this.#dependencies.simulations.getInternalSuiteSummaries(input);
  }

  /** How many scenarios the project holds. */
  count(input: { projectId: string }): Promise<number> {
    return this.#dependencies.scenarios.count(input);
  }

  /** One live scenario; throws `ScenarioNotFoundError` when it does not exist or is archived. */
  getById(input: ScenarioIdInput): Promise<Scenario> {
    return this.#dependencies.scenarios.getById(input);
  }

  /** One scenario, archived ones included. */
  readByIdIncludingArchived(input: ScenarioIdInput): Promise<ScenarioLookup> {
    return this.#dependencies.scenarios.readByIdIncludingArchived(input);
  }

  async checkModelsForSave(input: ScenarioModelCheck): Promise<ModelSaveWarning[]> {
    const { projectId, saved } = input;
    const models = [input.simulatorModel, input.judgeModel].flatMap((model) => model ?? []);
    if (models.length === 0) return [];
    const savedModels = [saved?.simulatorModel, saved?.judgeModel].flatMap((model) => model ?? []);
    return this.#dependencies.modelProviders.checkModelsForSave({ projectId, models, savedModels });
  }

  /**
   * Creates a scenario, attributed to the caller who asked for it. The attribution is here rather
   * than in each door because "who last touched this" is a property of the act, not of the
   * transport it arrived over.
   */
  async create(
    input: Omit<ScenarioCreateInput, "lastUpdatedById">,
    by: ScenarioCaller,
    options: { sourceTemplateId?: string } = {},
  ): Promise<Scenario> {
    await this.#dependencies.creationCaps.assertScenarioCreationAllowed({
      projectId: input.projectId,
      operatorId: by.label === "user" ? by.id : undefined,
      sourceTemplateId: options.sourceTemplateId,
    });
    const scenario = await this.#dependencies.scenarios.create(
      {
        ...input,
        // REST can name an explicit actor when its credential names no person;
        // `by.id` alone would answer "the key" or "the project", neither a
        // `User` row. tRPC, always a signed-in person, keeps the old behavior.
        lastUpdatedById: input.actor ? input.actor.userId : by.id,
      },
      options,
    );

    this.reportScenarioCreated({ scenario, projectId: input.projectId, userId: by.id });

    return scenario;
  }

  /**
   * Records the write on the scenario's own pipeline, without making the caller
   * wait for it and without letting the report fail the create.
   */
  private reportScenarioCreated(input: {
    scenario: Scenario;
    projectId: string;
    userId: string;
  }): void {
    const { scenario, projectId, userId } = input;
    const onboardingVariant = Promise.resolve(projectId)
      .then((id) => this.#dependencies.projects.resolveOrgAdmin(id))
      .then(
        (admin) => admin.onboardingVariant,
        // A variant that cannot be read leaves the milestone without it, as before the experiment.
        () => null,
      );
    void Promise.all([this.#dependencies.scenarios.count({ projectId }), onboardingVariant])
      .then(([scenarioCount, variant]) => {
        if (!this.#lifecycleCommands) {
          throw new Error("scenario_lifecycle pipeline senders are not connected yet");
        }
        return this.#lifecycleCommands.recordScenarioCreated.send({
          tenantId: projectId,
          occurredAt: nowInstant().epochMilliseconds,
          scenarioId: scenario.id,
          projectId,
          userId,
          scenarioCount,
          onboardingVariant: variant,
        });
      })
      .catch((error: unknown) => {
        lifecycleLogger.error({ error, projectId }, "failed to record a created scenario");
      });
  }

  /**
   * Records that the project ran the set, once per project and set (the event's idempotency key),
   * without making the run wait for it. Platform-owned sets are left out.
   */
  private reportSimulationSetCreated(
    input: Readonly<{ projectId: string; scenarioSetId: string }>,
  ): void {
    const { projectId, scenarioSetId } = input;
    if (!isCountedScenarioSet(scenarioSetId)) return;
    Promise.resolve()
      .then(() => {
        if (!this.#lifecycleCommands) {
          throw new Error("scenario_lifecycle pipeline senders are not connected yet");
        }
        return this.#lifecycleCommands.recordSimulationSetCreated.send({
          tenantId: projectId,
          occurredAt: nowInstant().epochMilliseconds,
          scenarioSetId,
          projectId,
        });
      })
      .catch((error: unknown) => {
        lifecycleLogger.error({ error, projectId }, "failed to record a created simulation set");
      });
  }

  /** scenario_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline({
    eventStore,
  }: { eventStore?: OwnEventStore | undefined } = {}): ScenarioTraceErasurePipeline {
    this.#dependencies.traceErasure.bindErasureEvents(eventStore);
    return this.#dependencies.traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<ScenarioTraceErasurePipeline>): void {
    this.#dependencies.traceErasure.connect(commands);
  }

  /** The scenario lifecycle pipeline this module registers, built once by {@link create}. */
  lifecyclePipeline(): ScenarioLifecyclePipeline {
    return this.#lifecycle;
  }

  /** Binds the built lifecycle pipeline's own senders. */
  connectLifecycleCommands(commands: EventingCommands<ScenarioLifecyclePipeline>): void {
    this.#lifecycleCommands = commands;
  }

  /** simulation_processing, built per role: the execution pool exists only where it drains. */
  simulationPipeline(setup: SimulationPipelineSetup): SimulationProcessingPipelineDefinition {
    this.#dependencies.traceErasure.bindRunEvents(setup.eventStore);
    return this.#simulationProcessing.buildPipeline(setup);
  }

  /** Binds simulation_processing's own senders; every simulation write goes through them. */
  connectSimulationCommands(
    commands: EventingCommands<SimulationProcessingPipelineDefinition>,
  ): void {
    this.#simulationCommands.connect(commands);
  }

  /**
   * Saves a scenario, attributed to its caller: `lastUpdatedById` is who last touched the row,
   * `actor` who authored the VERSION. REST names an explicit actor when its credential names no
   * person; then the version has no user and the row keeps its last editor.
   */
  update(
    input: Omit<ScenarioUpdateInput, "lastUpdatedById">,
    by: ScenarioCaller,
  ): Promise<Scenario> {
    const actor = input.actor ?? this.authorFor(by);
    return this.#dependencies.scenarios.update({
      ...input,
      ...(actor.userId === null ? {} : { lastUpdatedById: actor.userId }),
      actor,
    });
  }

  /** Archives one scenario. */
  archive(input: ScenarioIdInput): Promise<Scenario> {
    return this.#dependencies.scenarios.archive(input);
  }

  /** Archives several scenarios, reporting each failure rather than stopping. */
  batchArchive(input: {
    ids: string[];
    projectId: string;
  }): Promise<{ archived: string[]; failed: { id: string; error: string }[] }> {
    return this.#dependencies.scenarios.batchArchive(input);
  }

  /** Files one scenario in a test suite, or unfiles it when `testSuiteId` is null. */
  moveToTestSuite(input: ScenarioMoveInput): Promise<Scenario> {
    return this.#dependencies.scenarios.moveToTestSuite(input);
  }

  /** Copies a scenario, attributed to the caller who asked for it. */
  async duplicate(
    input: Omit<ScenarioDuplicateInput, "lastUpdatedById">,
    by: ScenarioCaller,
  ): Promise<Scenario> {
    await this.#dependencies.creationCaps.assertScenarioCreationAllowed({
      projectId: input.projectId,
      operatorId: by.label === "user" ? by.id : undefined,
    });
    return this.#dependencies.scenarios.duplicate({ ...input, lastUpdatedById: by.id });
  }

  // -- version history -------------------------------------------------------

  /** One page of a scenario's saved versions. */
  listVersions(input: ScenarioVersionListInput): Promise<{
    versions: ScenarioVersionSummary[];
    nextCursor: number | null;
  }> {
    return this.#dependencies.scenarios.listVersions(input);
  }

  /** One saved version in full. */
  getVersion(input: ScenarioVersionInput): Promise<ScenarioVersionDetail> {
    return this.#dependencies.scenarios.getVersion(input);
  }

  /** Makes a saved version current again, attributed to its caller. */
  restoreVersion(
    input: Omit<ScenarioVersionRestoreInput, "actor">,
    by: ScenarioCaller,
  ): Promise<Scenario> {
    return this.#dependencies.scenarios.restoreVersion({
      ...input,
      actor: this.authorFor(by),
    });
  }

  /**
   * The profiles behind a set of author ids. The version history stores only the id of whoever
   * saved each version; the name a person reads is resolved from it.
   */
  getUserProfiles(input: UserProfilesInput): Promise<UserFullProfile[]> {
    return this.#dependencies.users.getProfiles(input);
  }

  // -- running a scenario ----------------------------------------------------

  /**
   * What the run reads as `params.NAME` and what it reads as `secrets.NAME`:
   * the scenario's declared defaults, with the supplied values over the top,
   * and the secret values split out and encrypted.
   */
  resolveRunParameters(
    input: ResolveScenarioRunParametersInput,
  ): Promise<ResolvedScenarioRunParameters> {
    return this.#dependencies.scenarios.resolveRunParameters(input);
  }

  launchRun(input: ScenarioLaunchRunInput): Promise<ScenarioRunScheduled> {
    return this.#runLaunch.launch(input);
  }

  /** Validates a run against its target before anything is queued. */
  prefetchExecution(
    input: ScenarioExecutionPrefetchInput,
  ): Promise<ScenarioExecutionPrefetchResult> {
    return this.#dependencies.prefetcher.prefetch(input);
  }

  /** Closes a run that can no longer finish on its own; the stalled-runs task's one write. */
  finishUnsuccessfulRun(input: ScenarioUnsuccessfulExecutionInput): Promise<void> {
    return this.#dependencies.failures.finishUnsuccessfulRun(input);
  }

  /**
   * The author-assist door's one budget question, answered before its model
   * is resolved: counts the generation against the project's tier-effective
   * window and refuses the overage.
   */
  assertScenarioGenerateWithinBounds(input: { projectId: string }): Promise<void> {
    return this.#dependencies.generateBounds.assertGenerateWithinBounds(input);
  }

  /** Refuses a new run once the project's organization is past its plan's monthly run cap. */
  assertSimulationRunAllowed(input: { projectId: string }): Promise<void> {
    return this.#dependencies.creationCaps.assertRunAllowed({ projectId: input.projectId });
  }

  /**
   * Dispatches the queued command, which is what writes QUEUED state before the execution job is
   * scheduled — the same order the suite execution port uses. The resolved parameters travel on the
   * metadata, which is the only channel that carries them into execution.
   */
  async queueSimulationRun(input: QueueSimulationRunInput): Promise<void> {
    const batch = { projectId: input.projectId, batchRunId: input.batchRunId };
    if (await this.#dependencies.batchStops.isStopped(batch)) {
      throw new ScenarioBatchStoppedError(input);
    }
    const target = await this.#dependencies.connectedTargets.resolve({
      projectId: input.projectId,
      target: input.target,
      actorId: input.actor?.id,
    });
    const secretParameterNames = Object.keys(input.secretParameters);
    const metadata = {
      // The reserved namespace records the target this run was pointed at, the
      // scenario version it was queued from, who started it and the models it
      // resolved, the same way a suite run does.
      langwatch: {
        targetReferenceId: target.referenceId,
        targetType: target.type,
        ...(input.targetKey !== undefined ? { targetKey: input.targetKey } : {}),
        ...(input.targetParameters !== undefined
          ? { targetParameters: input.targetParameters }
          : {}),
        ...(input.scenarioVersion !== undefined ? { scenarioVersion: input.scenarioVersion } : {}),
        ...withActor(input.actor),
        ...withPlanModels(input),
        ...(input.traceQuietPeriodMs != null
          ? { traceQuietPeriodMs: input.traceQuietPeriodMs }
          : {}),
        ...(input.traceWaitTimeoutMs != null
          ? { traceWaitTimeoutMs: input.traceWaitTimeoutMs }
          : {}),
        ...withResolvedModels(input.resolvedModels),
        ...(input.keepData ? { keepData: true } : {}),
      },
      ...withNote(input.note),
      ...(Object.keys(input.parameters).length > 0 ? { parameters: input.parameters } : {}),
      ...(secretParameterNames.length > 0 ? { secretParameterNames } : {}),
    };

    // Admitting counts the run, so it comes last: a target that fails to resolve keeps no slot.
    await this.#dependencies.creationCaps.assertRunAllowed({
      projectId: input.projectId,
      scenarioRunId: input.scenarioRunId,
    });

    await this.#dependencies.simulations.queueRun({
      tenantId: input.projectId,
      scenarioRunId: input.scenarioRunId,
      scenarioId: input.scenarioId,
      batchRunId: input.batchRunId,
      scenarioSetId: input.setId,
      name: input.name,
      metadata,
      ...(secretParameterNames.length > 0 ? { secretParameters: input.secretParameters } : {}),
      target: {
        type: target.type,
        referenceId: target.referenceId,
        ...(input.target.scenarioMappings
          ? { scenarioMappings: input.target.scenarioMappings }
          : {}),
      },
      ...(input.evaluators ? { evaluators: input.evaluators } : {}),
      occurredAt: nowInstant().epochMilliseconds,
    });

    // A stop landing while this run was queued may have read the batch before the run showed.
    if (await this.#dependencies.batchStops.isStopped(batch)) {
      await this.cancelJob({
        projectId: input.projectId,
        scenarioSetId: input.setId,
        batchRunId: input.batchRunId,
        scenarioRunId: input.scenarioRunId,
        scenarioId: input.scenarioId,
      });
    }
  }

  computeRunMetrics(input: ComputeRunMetricsCommandData): Promise<void> {
    return this.#simulationCommands.computeRunMetrics(input);
  }

  /** Cancels one queued or running job. */
  cancelJob(input: CancelScenarioRunInput): Promise<{ cancelled: boolean }> {
    return this.#dependencies.scenarios.cancelJob(input);
  }

  /**
   * Cancels every job in one batch run. The stop is recorded first, so a run queued after it is
   * refused even before the run folds show it.
   */
  async cancelBatchRun(
    input: CancelScenarioBatchInput,
  ): Promise<{ cancelledCount: number; skippedCount: number }> {
    await this.#dependencies.batchStops.markStopped({
      projectId: input.projectId,
      batchRunId: input.batchRunId,
    });
    return this.#dependencies.scenarios.cancelBatchRun(input);
  }

  // -- reading what ran ------------------------------------------------------

  /**
   * The runs of one suite, or of every suite when no set is named. Which read answers is a domain
   * question, not a paging one: a named set reads that set and files each batch under it, and an
   * absent one reads across every suite and honours a conditional fetch.
   */
  async readSuiteRunData(input: {
    projectId: string;
    scenarioSetId?: string;
    limit: number;
    cursor?: string;
    startDate?: number;
    endDate?: number;
    sinceTimestamp?: number;
  }): Promise<SimulationAllSuitesRunData> {
    const { projectId, scenarioSetId, limit, cursor, startDate, endDate, sinceTimestamp } = input;

    if (scenarioSetId) {
      // Single suite/set view — no conditional fetch support yet.
      const data = await this.#dependencies.simulations.getRunDataForScenarioSet({
        projectId,
        scenarioSetId,
        limit,
        cursor,
        startDate,
        endDate,
      });

      const scenarioSetIds: Record<string, string> = {};
      for (const run of data.runs) {
        if (run.batchRunId) {
          scenarioSetIds[run.batchRunId] = scenarioSetId;
        }
      }

      return {
        changed: true,
        lastUpdatedAt: 0,
        runs: data.runs,
        scenarioSetIds,
        hasMore: data.hasMore,
        nextCursor: data.nextCursor,
      };
    }

    // Cross-suite view — supports conditional fetch via sinceTimestamp.
    return this.#dependencies.simulations.getRunDataForAllSuites({
      projectId,
      limit,
      cursor,
      startDate,
      endDate,
      sinceTimestamp,
    });
  }

  /** The project's suites, summarised. */
  getScenarioSetsData(input: SimulationProjectDateRangeInput): Promise<SimulationSetData[]> {
    return this.#dependencies.simulations.getScenarioSetsData(input);
  }

  /** The latest run result per test case inside the window. */
  getLastResultSummaries(
    input: SimulationLastResultSummariesInput,
  ): Promise<SimulationLastResultSummary[]> {
    return this.#dependencies.simulations.getLastResultSummaries(input);
  }

  /** The latest update across the project's runs — a cheap freshness probe. */
  getLastUpdatedAt(input: SimulationLastUpdatedInput): Promise<number> {
    return this.#dependencies.simulations.getLastUpdatedAt(input);
  }

  /** One page of one suite's runs. */
  getRunDataForScenarioSet(
    input: SimulationScenarioSetRunsInput,
  ): Promise<{ runs: SimulationRunData[]; nextCursor?: string; hasMore: boolean }> {
    return this.#dependencies.simulations.getRunDataForScenarioSet(input);
  }

  /** One run by its id. No date window, so old runs stay reachable. */
  findScenarioRunData(input: SimulationScenarioRunInput): Promise<SimulationRunData | null> {
    return this.#dependencies.simulations.findScenarioRunData(input);
  }

  getRunState(input: SimulationScenarioRunInput): Promise<SimulationRunData> {
    return this.#dependencies.runViews.getRunState(input);
  }

  listSimulationRuns(input: SimulationRunListInput): Promise<SimulationRunListResponse> {
    return this.#dependencies.runViews.listRuns(input);
  }

  getSimulationRun(input: SimulationRunLookupInput): Promise<SimulationRunRestResponse> {
    return this.#dependencies.runViews.getRun(input);
  }

  getBatchSummary(input: {
    projectId: string;
    batchRunId: string;
  }): Promise<SimulationBatchSummaryRest> {
    return this.#dependencies.runViews.getBatchSummary(input);
  }

  /** How many batch runs one suite has, for its pagination. */
  getBatchRunCountForScenarioSet(input: SimulationExternalSetCountInput): Promise<number> {
    return this.#dependencies.simulations.getBatchRunCountForScenarioSet(input);
  }

  /** The pre-aggregated batch history one suite's sidebar renders. */
  getBatchHistoryForScenarioSet(
    input: SimulationBatchHistoryInput,
  ): Promise<SimulationBatchHistory> {
    return this.#dependencies.simulations.getBatchHistoryForScenarioSet(input);
  }

  /** One batch run's runs. No date window, so old batches open directly. */
  getRunDataForBatchRun(input: SimulationBatchRunInput): Promise<SimulationBatchRunData> {
    return this.#dependencies.simulations.getRunDataForBatchRun(input);
  }

  /** Summaries for the suites the SDK and CI report into. */
  getExternalSetSummaries(
    input: SimulationProjectDateRangeInput,
  ): Promise<SimulationExternalSetSummary[]> {
    return this.#dependencies.simulations.getExternalSetSummaries(input);
  }

  /** Runs across every suite, one page at a time. */
  async getRunDataForAllSuites(
    input: SimulationAllSuitesInput,
  ): Promise<SimulationAllSuitesRunData> {
    return this.#dependencies.simulations.getRunDataForAllSuites(input);
  }

  // -- the live stream -------------------------------------------------------

  /** Relays frames from the project's fan-out until its subscriber disconnects. */
  simulationUpdates(input: {
    projectId: string;
    signal?: AbortSignal;
  }): AsyncIterable<SimulationStreamFrame> {
    return this.#dependencies.updates.watch(input);
  }

  acceptVoiceMediaUpgrade(upgrade: VoiceMediaUpgrade): void {
    this.#dependencies.voiceMedia.accept(upgrade);
  }

  watchSimulationUpdates(input: SimulationUpdateWatchInput): AsyncIterable<SimulationStreamFrame> {
    return this.#dependencies.updates.watchForTab(input);
  }

  /**
   * Registers a browser tab as present, and claims any navigate parked for it.
   */
  startTabPresence(registration: ScenarioTabRegistration): Promise<ScenarioTabPresence> {
    return startScenarioTabPresence({
      registration,
      registry: this.#dependencies.scenarioTabs,
    });
  }

  // -- the results tab --------------------------------------------------------

  /** The stat strip and the group rows for one grouping, aggregated in the database. */
  getResultsOverview(input: {
    filter: ResultsFilter;
    groupBy: ResultsGroupBy;
  }): Promise<ResultsOverview> {
    return this.#dependencies.resultAtoms.getOverview(input);
  }

  /** One page of atoms, newest first. A drill-down, never a total. */
  getResultAtoms(input: {
    filter: ResultsFilter;
    limit: number;
    cursor?: string;
  }): Promise<{ atoms: ResultAtom[]; nextCursor?: string; hasMore: boolean }> {
    return this.#dependencies.resultAtoms.getAtoms(input);
  }

  /** The scenarios that ran from code inside the window, for the scenario filter. */
  getCodeScenarios(input: {
    projectId: string;
    startDate: number;
    endDate?: number;
  }): Promise<CodeScenario[]> {
    return this.#dependencies.resultAtoms.getCodeScenarios(input);
  }

  /** The targets the window names that the stored agent and prompt lists cannot. */
  getRunTargets(input: {
    projectId: string;
    startDate: number;
    endDate?: number;
  }): Promise<RunTarget[]> {
    return this.#dependencies.resultAtoms.getRunTargets(input);
  }

  /** Every configuration this project's run plans already ran with, newest first. */
  async getRunConfigurations(input: {
    projectId: string;
    startDate?: number;
    endDate?: number;
    limit?: number;
  }): Promise<RunConfigurationEntryResponse[]> {
    const entries = await this.#dependencies.runConfigurations.getEntries(input);
    return entries.map((entry) => ({ ...entry, lastRunAt: toDate(entry.lastRunAt) }));
  }

  // -- the platform's own links ------------------------------------------

  /** A deployment that serves these families but named no public origin refuses by name. */
  platformUrl(input: {
    projectId: string;
    projectSlug: string;
    resource: { scenarioId: string } | { scenarioRunId: string };
  }): Promise<string> {
    return this.#dependencies.platformLinks.resourceUrl(input);
  }

  /** The pass/fail counts of one batch run, or null when the project holds none. */
  findBatchSummary(input: {
    projectId: string;
    batchRunId: string;
  }): Promise<SimulationBatchSummary | null> {
    return this.#dependencies.simulations.findBatchSummary(input);
  }

  /** The usage report's figures (ADR-156, section 10). */
  async countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<ScenarioUsageCount> {
    return { runs: await this.#dependencies.simulations.countUsage(input) };
  }

  /** Staff investigation counts (ADR-202): ids and counts only. */
  findRunCountsByProject(input: SimulationRunCountsInput): Promise<SimulationProjectRunCount[]> {
    if (input.until <= input.since) return Promise.resolve([]);
    return this.#dependencies.simulations.findRunCountsByProject(input);
  }

  listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage> {
    return this.#dependencies.storedErrors.listLeftovers(input);
  }
}

/** Payload broadcast when a queued or running scenario must be cancelled. */
export type CancellationMessage = {
  projectId: string;
  scenarioRunId: string;
  batchRunId?: string;
};

/** Publishes a cancellation signal to the worker fleet. */
export interface CancellationPublisher {
  publish(message: CancellationMessage): Promise<void>;
}

/** Receives cancellation signals sent to the worker fleet. */
export interface CancellationSubscriber {
  subscribe(onCancellation: (message: CancellationMessage) => void): Promise<() => Promise<void>>;
}

export interface ScenarioChildEnvironment {
  labels: string[];
  telemetry: { endpoint: string; apiKey: string };
  /** The caller's provider keys for a voice target's TTS and transcription; never logged. */
  callerEnv?: Record<string, string>;
  /** The target declares scenario hooks, which only the Node child calls (ADR-180). */
  callsHooks?: boolean;
  /** The scenario is a red team attack, which only the Node child plays. */
  runsRedTeam?: boolean;
}

export interface ScenarioChildExecutionSession {
  execute(data: ChildProcessJobData): Promise<ScenarioExecutionResult>;
  abort(): Promise<void>;
}

/**
 * Runs one agent-test turn in a fresh scenario child, the way a simulation runs, and reads back
 * the child's answer line. The agent's adapter never runs in the process serving the request.
 */
export interface AgentTestTurnChild {
  run(input: {
    job: AgentTestTurnJob;
    environment: ScenarioChildEnvironment;
    logContext: ScenarioLogContext;
  }): Promise<AgentTestTurnAnswer>;
}

export interface ScenarioChildBootstrap {
  start(input: {
    jobData: ExecutionJobData;
    environment: ScenarioChildEnvironment;
  }): Promise<ScenarioChildExecutionSession>;
}

export interface ScenarioClock {
  now(): Instant;
}

/** Complete submission capability used by the Scenario execution service. */
export interface ScenarioExecutionPool {
  submit(input: ScenarioExecutionJob): void;
}

export interface ScenarioExecutionRunner {
  execute(jobData: ExecutionJobData): Promise<void>;

  skipCancelled(jobData: ExecutionJobData): void;
}

export interface ScenarioId {
  next(): string;
}

export interface ScenarioTestSuiteId {
  next(): string;
}

export interface ScenarioProcessorServiceMetrics {
  started(): void;

  completed(durationMs: number): void;

  failed(): void;
}

/** Encrypts the opaque secret values that travel with a queued scenario run. */
export interface ScenarioSecretCipher {
  encrypt(plaintext: string): string;

  decrypt(ciphertext: string): string;
}

export interface ScenarioTabStore {
  refresh(input: { key: string; member: string; score: number; ttlSeconds: number }): Promise<void>;

  retire(input: { key: string; member: string; score: number }): Promise<void>;

  countAfter(input: { key: string; cutoff: number }): Promise<number>;

  setPending(input: { key: string; url: string; ttlSeconds: number }): Promise<void>;

  takePending(key: string): Promise<TakenPendingNavigate>;
}
