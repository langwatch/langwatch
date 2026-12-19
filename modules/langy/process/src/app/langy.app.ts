import { AgentApi } from "@langwatch/agent-contract";
import type { ProtocolConnection } from "@langwatch/api";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import type { RestIdentity } from "@langwatch/api/hosting";
import { BearerIdentity } from "@langwatch/api/rest";
import type { SessionKeyPresented } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  EventingCommands,
  EventingParticipation,
  PriorEventsRead,
  StaticPipelineDefinition,
} from "@langwatch/eventing";
import { ExperimentApi } from "@langwatch/experiment-contract";
/**
 * The Langy feature's application: what its doors call. It holds every service and process
 * capability the feature's api files reach, and it is the one typed thing a transport is given.
 */
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { GithubApi } from "@langwatch/github-contract";
import {
  type LangyAttachment,
  type LangyAttachmentConfirmInput,
  type LangyAttachmentUpload,
  type LangyAttachmentUploadInput,
  type LangyConversationDetail,
  type LangyMirrorSettings,
  type LangyConversationEventPage,
  type LangyConversationListPage,
  type LangyControlFramesInput,
  type LangyControlPollInput,
  type LangyControlRegisterInput,
  type LangyControlRegistered,
  type PlatformFrame,
  type LangyCredentialSession,
  type LangyEgressAllowlist,
  type LangyMessageRow,
  type LangyLocalRecord,
  type LangyMessagePart,
  type LangyMessageRole,
  LangyApi,
  type LangyApi as LangyApiContract,
  type LangyGetPageInput,
  type LangyGetEventsAfterInput,
  type LangyFindByIdVisibleInput,
  type LangyGetAllByConversationInput,
  type LangyDeleteByIdInput,
  type LangyUpdateByIdInput,
  type LangyForkByIdInput,
  type LangyWarmConversationWorkerInput,
  type LangyRevokeWorkerSessionKeyInput,
  type LangyTurnExistsInput,
  type LangyFindRunTokenInput,
  type LangyRecordToolCallStartedInput,
  type LangyRecordToolCallCompletedInput,
  type LangyRecordTurnHandoffInput,
  type LangyRecordPlanUpdatedInput,
  type LangyTurnSettlementWait,
  type LangyTurnSettlementWaitInput,
  assertLangyServerConfig,
  langyConfig,
  langySecrets,
  renderLangyTurnContext,
  type LangyServerConfig,
  type LangyUsageCount,
  type LangyTurnFacts,
  type LangyTurnOutcomeCounts,
  type LangyRelayConnection,
  type LocalControlConnectionOpened,
  type LocalControlKeyHolder,
  type RelayTally,
  type LangyConversationDetailDto,
  type LangyConversationEventPageDto,
  type LangyConversationListPageDto,
  type LangyConversationMessagesDto,
  type LangyPanelCall,
  type LangyStreamFrame,
  type LangyTeamAccessDto,
  type langyAnswerLocalPermissionInputSchema,
  type langyAnswerQuestionInputSchema,
  type langyClaimUiActionInputSchema,
  type langyCompleteUiActionInputSchema,
  type langyContinueConversationInputSchema,
  type langyConversationUpdateFrameSchema,
  type langyEgressGetInputSchema,
  type langyEgressSetInputSchema,
  type langyEgressStateSchema,
  type langyEventsAfterInputSchema,
  type langyFeedbackPromptShownInputSchema,
  type langyForkInputSchema,
  type langyListInputSchema,
  type langyLocalWorkspaceStatusSchema,
  type langyPanelConversationInputSchema,
  type langyPanelCreateConversationInputSchema,
  type langyProjectInputSchema,
  type langyRecordFeedbackInputSchema,
  type langyRenameInputSchema,
  type langySetCodeAccessPreferenceInputSchema,
  type langySetLocalPolicyInputSchema,
  type langyStopTurnPanelInputSchema,
  type langyTurnStreamInputSchema,
  type langyWarmWorkerInputSchema,
} from "@langwatch/langy-contract";
import type * as langyContractModule from "@langwatch/langy-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import { OnboardingApi } from "@langwatch/onboarding-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { PresenceApi } from "@langwatch/presence-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import { ScenarioApi } from "@langwatch/scenario-contract";
import { SecretApi } from "@langwatch/secret-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";
import type { z } from "zod";

import type { LangyWorker } from "../channels/langy-worker.channel.ts";
import type { LangyChannels } from "../channels/langy.channels.ts";
import { RedisLangyConversationProducerRepository } from "../eventing/langy-conversation-producer.pipeline.ts";
import { EventingLangyConversationAdapter } from "../eventing/langy-conversation-runtime.pipeline.ts";
import { LangyConversationCommandSenders } from "../eventing/langy-conversation.commands.ts";
import type { LangyConversationCommands } from "../eventing/langy-conversation.commands.ts";
import type { LangyConversationDefinition } from "../eventing/langy-conversation.pipeline.ts";
import {
  buildLangyGuidedOnboardingPipeline,
  type LangyGuidedOnboardingPipeline,
} from "../eventing/langy-guided-onboarding.pipeline.ts";
import { buildLangyMaintenancePipeline } from "../eventing/langy-maintenance.pipeline.ts";
import { LangyConversationEventLogService } from "../features/conversation/services/langy-conversation-event-log.service.ts";
import { LangyConversationUpdateService } from "../features/conversation/services/langy-conversation-update.service.ts";
import { LangyConfirmationAnswersService } from "../features/delete-confirmation/services/langy-confirmation-answers.service.ts";
import { LangyDeleteConfirmationService } from "../features/delete-confirmation/services/langy-delete-confirmation.service.ts";
import { LangyCiFollowUpService } from "../features/github/services/langy-ci-follow-up.service.ts";
import { LangyGithubPrPermitService } from "../features/github/services/langy-github-pr-permit.service.ts";
import {
  LANGY_GITHUB_PRS_PER_DAY,
  LangyGithubPrQuotaService,
} from "../features/github/services/langy-github-pr-quota.service.ts";
import { LangyGithubTurnTokenService } from "../features/github/services/langy-github-turn-token.service.ts";
import { LocalControlConnectionService } from "../features/local-control/services/langy-local-control-connection.service.ts";
import { LocalControlLongPollService } from "../features/local-control/services/langy-local-control-long-poll.service.ts";
import { LangyLocalControlRuntimeService } from "../features/local-control/services/langy-local-control-runtime.service.ts";
import type { LocalControlRuntime } from "../features/local-control/services/langy-local-control-runtime.service.ts";
import { LangyLocalControlTerminalService } from "../features/local-control/services/langy-local-control-terminal.service.ts";
import { LocalControlSessionCoreService } from "../features/local-control/services/langy-local-session.service.ts";
import { LangyLocalWorkerService } from "../features/local-control/services/langy-local-worker.service.ts";
import { LangyLocalWorkspaceService } from "../features/local-control/services/langy-local-workspace.service.ts";
import { LangyPanelAccessService } from "../features/panel/services/langy-panel-access.service.ts";
import { LangyPanelConversationService } from "../features/panel/services/langy-panel-conversation.service.ts";
import { LangyPanelEgressService } from "../features/panel/services/langy-panel-egress.service.ts";
import { LangyPanelLocalService } from "../features/panel/services/langy-panel-local.service.ts";
import { LangyPanelTurnStreamService } from "../features/panel/services/langy-panel-turn-stream.service.ts";
import { LangySessionKeyMetricsOtelService } from "../features/session-key/services/langy-session-key-metrics-otel.service.ts";
import type { LangySessionKeyService } from "../features/session-key/services/langy-session-key.service.ts";
import { LangyVirtualKeyGatewayService } from "../features/session-key/services/langy-virtual-key-gateway.service.ts";
import { LangyVirtualKeyProvisioningService } from "../features/session-key/services/langy-virtual-key-provisioning.service.ts";
import { LangyAttachmentService } from "../features/turn/services/langy-attachment.service.ts";
import { LangyMemberPostService } from "../features/turn/services/langy-member-post.service.ts";
import { LangyQueuedTurnStartService } from "../features/turn/services/langy-queued-turn-start.service.ts";
import { LangyTurnCostService } from "../features/turn/services/langy-turn-cost.service.ts";
import { LangyTurnSettlementWaiterService } from "../features/turn/services/langy-turn-settlement-waiter.service.ts";
import type { LangyTurnLocalWork } from "../features/turn/services/langy-turn-shared.service.ts";
import { LangyTurnsBoundsService } from "../features/turn/services/langy-turns-bounds.service.ts";
import { LangyUnattendedTurnService } from "../features/turn/services/langy-unattended-turn.service.ts";
import { LangyUiActionBackendService } from "../features/ui-action/services/langy-ui-action-backend.service.ts";
import { LangyUiActionCatalogService } from "../features/ui-action/services/langy-ui-action-catalog.service.ts";
import { LangyUiActionDoorService } from "../features/ui-action/services/langy-ui-action-door.service.ts";
import { LangyUiActionExperimentBackendService } from "../features/ui-action/services/langy-ui-action-experiment-backend.service.ts";
import { LangyUiActionPageService } from "../features/ui-action/services/langy-ui-action-page.service.ts";
import { LangyUiActionSurfaceService } from "../features/ui-action/services/langy-ui-action-surface.service.ts";
import { LangyUiActionService } from "../features/ui-action/services/langy-ui-action.service.ts";
import type { LangyRepositories } from "../repositories/langy-repositories.registry.ts";
import { RedisLangyTurnRelayRepository } from "../repositories/redis/redis.langy-turn-relay.repository.ts";
import { readSessionKeyCredential } from "../rules/langy-local-control-connect.rules.ts";
import { langyWorkerRuntimeOf } from "../rules/langy-worker-runtime.rules.ts";
import { LangyAccessService } from "../services/langy-access.service.ts";
import { LangyAnalyticsEventStorageService } from "../services/langy-analytics-event-storage.service.ts";
import { LangyBlockMetricsOtelService } from "../services/langy-block-metrics-otel.service.ts";
import { LangyGuidedKickoffService } from "../services/langy-guided-kickoff.service.ts";
import { LangyGuidedOnboardingService } from "../services/langy-guided-onboarding.service.ts";
import { LangyInternalService } from "../services/langy-internal.service.ts";
import { LangyModelService } from "../services/langy-model.service.ts";
import { LangyNavigateFallbackService } from "../services/langy-navigate-fallback.service.ts";
import { LangyNavigateResourceLocatorService } from "../services/langy-navigate-resource-locator.service.ts";
import {
  LangyPostgresService,
  type LangyServiceCompositionOptions,
} from "../services/langy-postgres.service.ts";
import { LangyRestCallerService } from "../services/langy-rest-caller.service.ts";
import { LangyRestMetricsOtelService } from "../services/langy-rest-metrics-otel.service.ts";
import { LangySkillGatesService } from "../services/langy-skill-gates.service.ts";
import { LangyTeamAccessService } from "../services/langy-team-access.service.ts";
import { LangyTeamReadGateService } from "../services/langy-team-read-gate.service.ts";
import { LangyTitleGeneratorService } from "../services/langy-title-generator.service.ts";
import type { LangyService, OpenLangyRelay } from "../services/langy.service.ts";
import { SetupSkillsService } from "../services/setup-skills.service.ts";

const relayLogger = createLogger("langwatch:langy:relay");

/** What the process composes this feature's application from. */
type LangyAppDependencies = {
  langy: LangyService;
  /** `LANGY_MIRROR_PROJECT_ID`; absent means nothing is mirrored. */
  mirrorProjectId: string | undefined;
  internalDoor: RestIdentity;
  /** The gate every Langy key's delete passes: a click on its card, or a refusal. */
  deleteConfirmations: LangyDeleteConfirmationService;
  /** The rows the module keeps outside its event log, chosen at boot. */
  repositories: LangyRepositories;
  /**
   * The SAME per-tenant fabric presence publishes on, reached through its
   * module API: both live channels ride one emitter per tenant rather
   * than a second of their own.
   */
  presence: PresenceApi;
  /** The per-project window every turn is counted against before it dispatches. */
  turnBounds: LangyTurnsBoundsService;
  /** Turns a module starts for a person who is not at the keyboard, read-only. */
  unattendedTurns: LangyUnattendedTurnService;
  /** Posts a module makes as the person who acted, queued while Langy is busy (ADR-232 d9). */
  memberPosts: LangyMemberPostService;
  /** Turns CI starts on the pull requests Langy opened. */
  ciFollowUps: LangyCiFollowUpService;
  /** Adds each priced model call to the turn that made it (ADR-232 decision 20). */
  turnCosts: LangyTurnCostService;
  virtualKeyProvisioning: LangyVirtualKeyProvisioningService;
  /** The rollout gate and key-owner bridge every key-authenticated door runs. */
  callers: LangyRestCallerService;
  uiActionDoor: LangyUiActionDoorService;
  /** What the local doors reach beyond `LangyApi` (ADR-129). */
  localControl: LangyLocalControl;
  localWorker: LangyLocalWorkerService;
  localControlTerminal: LangyLocalControlTerminalService;
  /** This process's long-poll shares, over the one session core. */
  longPoll: LocalControlLongPollService;
  sockets: LocalControlConnectionService;
  panelConversations: LangyPanelConversationService;
  /** A message's images: the signed upload and its confirmation. */
  attachments: LangyAttachmentService;
  panelTurnStream: LangyPanelTurnStreamService;
  panelLocal: LangyPanelLocalService;
  panelEgress: LangyPanelEgressService;
  /** The pipeline's senders, bound once the process registers it (§9). */
  conversationCommands: LangyConversationCommandSenders;
  /** The conversation's own event log; bound only where the role holds a readable one. */
  conversationEvents: LangyConversationEventLogService;
  /** The consume half of the pipeline: its folds, process manager and reactions. */
  conversationProcessing: EventingLangyConversationAdapter;
  /** langy_guided_onboarding, built once; its senders are bound when the process registers it. */
  guidedOnboarding: {
    pipeline: LangyGuidedOnboardingPipeline;
    senders: { commands?: EventingCommands<LangyGuidedOnboardingPipeline> };
  };
};

/** The local-control runtime, its durable commands, its peer reads and this origin. */
interface LangyLocalControl {
  runtime: LocalControlRuntime;
  commands: LangyConversationCommands;
  workspace: LangyLocalWorkspaceService;
  baseHost: string | undefined;
}

type LangySetup = FeatureSetup<
  typeof LangyModule.dependencies,
  LangyServerConfig,
  LangyRepositories,
  LangyChannels
>;

export class LangyModule implements LangyApiContract {
  static readonly contract: typeof LangyApi = LangyApi;
  /**
   * presence: same per-tenant fabric. featureFlags: deployment rollout store
   * the key-authenticated doors' rollout gate and owner bridge read.
   */
  static readonly dependencies = {
    presence: PresenceApi,
    featureFlags: FeatureFlagApi,
    /** The project→organization hop the turn window resolves through. */
    projects: ProjectApi,
    /** The plan the turn window resolves through. */
    plans: EntitlementApi,
    /** The local doors' peer reads and the session key a control request mints. */
    users: UserApi,
    github: GithubApi,
    modelProviders: ModelProviderApi,
    apiKeys: ApiKeyApi,
    authz: AuthzApi,
    /** Who is in a group, so a team's member list reaches people granted through one. */
    organizations: OrganizationApi,
    /** Langy's own gateway key: minted by the gateway, kept under a reserved project secret. */
    gateway: GatewayApi,
    secrets: SecretApi,
    /** The saved workbench an away page's UI action is applied to, and a navigate's experiment. */
    experiments: ExperimentApi,
    /** The agent a navigate with no remembered link opens, at the agent's own address. */
    agents: AgentApi,
    /** The resources a navigate with no remembered link opens, each looked up in its owner. */
    prompts: PromptApi,
    datasets: DatasetApi,
    workflows: WorkflowApi,
    monitors: MonitorApi,
    evaluators: EvaluatorApi,
    scenarios: ScenarioApi,
    /** Whether a failed turn belonged to guided onboarding, and where that failure is tracked. */
    onboarding: OnboardingApi,
    /** Where Langy's notifications are sent from: notification's Web Push. */
    notifications: NotificationService,
    /** The platform default retention the analytics grain is written on. */
    retention: DataRetentionApi,
    /** Where a message's images are uploaded to and read back from for the model. */
    storedObjects: StoredObjectApi,
  };
  static readonly config = langyConfig;
  static readonly secrets = langySecrets;

  static async create(setup: LangySetup): Promise<LangyModule> {
    const attachments = LangyAttachmentService.create({
      storedObjects: setup.dependencies.storedObjects,
    });
    const channel = attachments.withImages(setup.channels.worker);
    const { door, configured } = await setup.secrets.into(langySecrets.internal, (internalSecret) =>
      setup.secrets.into(langySecrets.internalPrevious, (previousToken) => {
        assertLangyServerConfig(setup.config, internalSecret);
        const configured = Boolean(setup.config.agentUrl && internalSecret);
        const door = BearerIdentity.create({
          name: "langy-internal",
          token: internalSecret,
          previousToken,
        });
        return { door, configured };
      }),
    );
    const adapter = LangyPostgresService.create({
      repositories: setup.repositories,
    });
    const sessionKeys = adapter.createSessionKeys({
      apiKeys: setup.dependencies.apiKeys,
      authz: setup.dependencies.authz,
      metrics: LangySessionKeyMetricsOtelService.create(),
      bindings: setup.repositories.deleteConfirmations,
    });
    const commands = LangyConversationCommandSenders.create();
    const conversationEvents = LangyConversationEventLogService.create();
    const workspace = LangyLocalWorkspaceService.create({
      users: setup.dependencies.users,
      github: setup.dependencies.github,
      projects: setup.dependencies.projects,
      modelProviders: setup.dependencies.modelProviders,
    });
    const callers = LangyRestCallerService.create({
      featureFlags: setup.dependencies.featureFlags,
      actors: setup.dependencies.users,
      projects: setup.dependencies.projects,
    });
    const buffer = setup.repositories.tokenBuffer.open();
    const confirmationAnswers = LangyConfirmationAnswersService.create({
      confirmations: setup.repositories.deleteConfirmations,
    });
    const runtime = LangyLocalControlRuntimeService.create({
      calls: setup.repositories.localCalls,
      userWaits: setup.repositories.localUserWaits,
      controlRequests: setup.repositories.localControlRequests,
      presence: setup.repositories.localPresence,
      workspace: setup.channels.workspace,
      projects: workspace,
      mintSessionKey: (input) => sessionKeys.mintForUser(input),
      events: commands,
      buffer,
      onAnswered: (wait) => confirmationAnswers.recordAnswer(wait),
      users: setup.dependencies.users,
    });
    const built = LangyModule.#composeInfrastructure({
      setup,
      // Main's preset: no agent, no turn worker, so a send refuses "Agent not configured".
      worker: configured ? channel : null,
      attachments,
      sessionKeys,
      // Stop ends the cards and commands the turn left on the developer's machine.
      localWork: runtime,
    });
    const { teamAccess, ...composition } = built;
    const langy = adapter.build({
      ...composition,
      commands,
      events: conversationEvents,
    });
    const deleteConfirmations = LangyDeleteConfirmationService.create({
      confirmations: setup.repositories.deleteConfirmations,
      answers: confirmationAnswers,
      waits: runtime.waits,
      localKeys: setup.repositories.localControlRequests,
      conversations: langy,
    });
    const core = LocalControlSessionCoreService.create({
      apiKeys: setup.dependencies.apiKeys,
      readCredential: readSessionKeyCredential,
      actors: setup.dependencies.users,
      baseHost: setup.config.publicBaseUrl,
      workspace: runtime.workspace,
      presence: runtime.presence,
      dispatcher: runtime.dispatcher,
      waits: runtime.waits,
      requests: runtime.requests,
      turns: LocalControlSessionCoreService.turnStarter({
        actors: setup.dependencies.users,
        turns: langy,
      }),
      conversations: langy,
      events: commands,
      buffer,
      skipGate: (gate) => workspace.canSkipPermissions(gate),
    });
    const persistence = adapter.eventing();
    const guidedOnboardingSenders: LangyAppDependencies["guidedOnboarding"]["senders"] = {};
    const guidedOnboarding = LangyGuidedOnboardingService.create({
      onboarding: setup.dependencies.onboarding,
      record: async (data) => {
        if (!guidedOnboardingSenders.commands) {
          throw new Error("langy_guided_onboarding pipeline senders are not connected yet");
        }
        await guidedOnboardingSenders.commands.recordGuidedOnboardingTurnFailed.send(data);
      },
      recordFirstMessageSeen: async (data) => {
        if (!guidedOnboardingSenders.commands) {
          throw new Error("langy_guided_onboarding pipeline senders are not connected yet");
        }
        await guidedOnboardingSenders.commands.recordLangyFirstMessageSeen.send(data);
      },
    });
    const conversationProcessing = EventingLangyConversationAdapter.create({
      queuedTurns: LangyQueuedTurnStartService.create({
        langy,
        admission: setup.repositories.admission,
        users: setup.dependencies.users,
        teamGate: built.teamGate ?? null,
      }),
      langyConversationProjectionStore: persistence.langyConversationState,
      langyConversationTurnProjectionStore: persistence.langyConversationTurnState,
      langyPullRequestStore: persistence.langyPullRequests,
      langyMessageProjectionStore: persistence.langyMessageStorage,
      langyAnalyticsEventProjectionStore: LangyAnalyticsEventStorageService.create({
        sink: setup.repositories.analyticsEvents,
        defaultRetentionDays: () => setup.dependencies.retention.getPlatformDefaultRetentionDays(),
      }),
      retention: {
        resolve: (tenantId) =>
          setup.dependencies.retention.getResolvedForProject({ projectId: tenantId }),
      },
      broadcast: LangyConversationUpdateService.create({ presence: setup.dependencies.presence }),
      admissions: persistence.langyTurnAdmission,
      buffer,
      handoffStore: setup.repositories.turnHandoff,
      worker: channel,
      titleGenerator: LangyTitleGeneratorService.create({
        messages: persistence.trustedMessages,
        models: setup.dependencies.modelProviders,
      }).generator(),
      sessionKeys,
      localConnectTurn: {
        presence: () => runtime.presence,
        turns: LocalControlSessionCoreService.turnStarter({
          actors: setup.dependencies.users,
          turns: langy,
        }),
      },
      guidedOnboarding: { reader: guidedOnboarding, facts: guidedOnboarding },
      webPush: {
        users: setup.dependencies.users,
        projects: setup.dependencies.projects,
        notifications: setup.dependencies.notifications,
      },
    });
    const longPoll = LocalControlLongPollService.create({ core });
    const sockets = LocalControlConnectionService.create({ core });
    setup.resources.own("Langy local-control workspace channel", () =>
      setup.channels.workspace.close(),
    );
    setup.resources.own("Langy local-control long-poll sessions", () => longPoll.close());
    setup.resources.own("Langy local-control sockets", () => sockets.close());
    const turnBounds = LangyTurnsBoundsService.create({
      entitlement: setup.dependencies.plans,
      projects: setup.dependencies.projects,
      rateLimits: setup.repositories.rateLimits,
    });
    const access = LangyPanelAccessService.create({
      featureFlags: setup.dependencies.featureFlags,
      projects: setup.dependencies.projects,
      authz: setup.dependencies.authz,
    });
    const catalog = LangyUiActionCatalogService.create();
    const uiActionDoor = LangyUiActionDoorService.create({
      callers,
      catalog,
      authz: setup.dependencies.authz,
      actions: LangyUiActionService.create({
        uiActions: setup.repositories.uiActions,
        conversations: { getById: (args) => langy.getById(args) },
        buffer: setup.repositories.tokenBuffer.open(),
        actions: catalog,
        backendRunner: LangyUiActionBackendService.create({
          backend: LangyUiActionExperimentBackendService.create({
            experiments: setup.dependencies.experiments,
            projects: setup.dependencies.projects,
          }),
          projects: setup.dependencies.projects,
        }).runner,
      }),
    });
    return new LangyModule({
      langy,
      mirrorProjectId: setup.config.mirrorProjectId?.trim() || undefined,
      uiActionDoor,
      internalDoor: door,
      deleteConfirmations,
      repositories: setup.repositories,
      presence: setup.dependencies.presence,
      turnBounds,
      unattendedTurns: LangyUnattendedTurnService.create({
        users: setup.dependencies.users,
        projects: setup.dependencies.projects,
        featureFlags: setup.dependencies.featureFlags,
        bounds: turnBounds,
        turns: langy,
        conversations: langy,
        teamGate: built.teamGate ?? null,
      }),
      memberPosts: LangyMemberPostService.create({
        langy,
        teamGate: built.teamGate ?? null,
        bounds: turnBounds,
        featureFlags: setup.dependencies.featureFlags,
      }),
      ciFollowUps: LangyCiFollowUpService.create({
        pullRequests: setup.repositories.pullRequests,
        conversations: persistence.langyConversationState,
        projects: setup.dependencies.projects,
        users: setup.dependencies.users,
        featureFlags: setup.dependencies.featureFlags,
        bounds: turnBounds,
        turns: langy,
      }),
      turnCosts: LangyTurnCostService.create({ turns: langy, commands }),
      virtualKeyProvisioning: LangyVirtualKeyProvisioningService.create({
        virtualKeys: built.credentials.virtualKeys,
      }),
      callers,
      localControl: { runtime, commands, workspace, baseHost: setup.config.publicBaseUrl },
      localWorker: LangyLocalWorkerService.create({
        runtime,
        commands,
        workspace,
        callers,
        conversations: langy,
        baseHost: setup.config.publicBaseUrl,
      }),
      localControlTerminal: LangyLocalControlTerminalService.create({
        requests: runtime.requests,
        permissions: setup.dependencies.authz,
        baseHost: setup.config.publicBaseUrl,
      }),
      longPoll,
      sockets,
      attachments,
      panelConversations: LangyPanelConversationService.create({
        access,
        langy,
        confirmations: deleteConfirmations,
        turnBounds,
        rateLimits: setup.repositories.rateLimits,
        presence: setup.dependencies.presence,
        uiActions: LangyUiActionPageService.create({ uiActions: setup.repositories.uiActions }),
        ...(built.teamGate ? { teamGate: built.teamGate } : {}),
        teamAccess,
        queuedPosts: setup.repositories.admission,
      }),
      panelTurnStream: LangyPanelTurnStreamService.create({
        access,
        langy,
        turnAccess: setup.repositories.turnAccess,
        openBuffer: () => setup.repositories.tokenBuffer.openBlocking(),
      }),
      panelLocal: LangyPanelLocalService.create({
        access,
        conversations: langy,
        runtime,
        commands,
        workspace,
        projects: setup.dependencies.projects,
        baseHost: setup.config.publicBaseUrl,
      }),
      panelEgress: LangyPanelEgressService.create({ access, langy }),
      conversationCommands: commands,
      conversationEvents,
      conversationProcessing,
      guidedOnboarding: {
        pipeline: buildLangyGuidedOnboardingPipeline(),
        senders: guidedOnboardingSenders,
      },
    });
  }

  /**
   * Everything `LangyPostgresService.build` needs besides `commands`: the turn's technical
   * collaborators, the worker credentials, block metrics, feedback prompts and the relay.
   */
  static #composeInfrastructure({
    setup,
    worker,
    attachments,
    sessionKeys,
    localWork,
  }: {
    setup: LangySetup;
    worker: LangyWorker | null;
    attachments: LangyAttachmentService;
    sessionKeys: LangySessionKeyService;
    localWork: LangyTurnLocalWork;
  }): Omit<LangyServiceCompositionOptions, "commands"> & { teamAccess: LangyTeamAccessService } {
    const { config, dependencies, repositories } = setup;
    const { publicBaseUrl } = config;
    const navigateFallback = LangyNavigateFallbackService.create({
      projects: dependencies.projects,
      resources: LangyNavigateResourceLocatorService.create({
        experiments: dependencies.experiments,
        agents: dependencies.agents,
        prompts: dependencies.prompts,
        datasets: dependencies.datasets,
        workflows: dependencies.workflows,
        monitors: dependencies.monitors,
        evaluators: dependencies.evaluators,
        scenarios: dependencies.scenarios,
        publicBaseUrl,
      }),
      publicBaseUrl,
    });
    // One team access: the gate asks it per read and turn, the panel lists members (ADR-232).
    const teamAccess = LangyTeamAccessService.create({
      authz: dependencies.authz,
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      teamRelease: LangyAccessService.create({ featureFlags: dependencies.featureFlags }),
      users: dependencies.users,
    });
    const teamGate = LangyTeamReadGateService.create({
      projects: dependencies.projects,
      team: teamAccess,
    });
    return {
      turns: {
        models: LangyModelService.create({ modelProviders: dependencies.modelProviders }),
        projects: dependencies.projects,
        teamGate,
        worker,
        attachments,
        tokenBuffer: repositories.tokenBuffer.open(),
        permits: LangyGithubPrPermitService.create(
          LangyGithubPrQuotaService.create({ pullRequests: repositories.pullRequests }),
        ),
        perDayPrCap: LANGY_GITHUB_PRS_PER_DAY,
        sessionKeys,
        // Rendering the composer's context chips is pure, and the contract package owns it.
        context: { render: renderLangyTurnContext },
        uiActionSurface: LangyUiActionSurfaceService.create(dependencies.featureFlags),
        skillGates: LangySkillGatesService.create(dependencies.featureFlags),
        guidedKickoff: LangyGuidedKickoffService.create({ onboarding: dependencies.onboarding }),
        metrics: { count: () => undefined },
        accessStore: repositories.turnAccess,
        handoffStore: repositories.turnHandoff,
        localWork,
      },
      credentials: {
        sessionKeys,
        teamKeys: dependencies.apiKeys,
        virtualKeys: LangyVirtualKeyGatewayService.create({
          secrets: dependencies.secrets,
          gateway: dependencies.gateway,
        }),
        github: LangyGithubTurnTokenService.create(dependencies.github),
        runtime: langyWorkerRuntimeOf({ config, publicBaseUrl }),
      },
      blockMetrics: LangyBlockMetricsOtelService.create(),
      feedbackPrompts: repositories.feedbackPrompts,
      teamGate,
      openRelay: LangyModule.#relayOpener({
        repositories,
        baseHost: publicBaseUrl ?? "",
        navigateFallback,
      }),
      // The panel's team read lists the members the turn path only checks.
      teamAccess,
    };
  }

  /**
   * One relay per pushed connection, as main's relay route built it: frames are
   * authenticated against the project-scoped handoff, deduplicated on the turn's
   * nonce set, fanned to the live buffer; an unremembered navigate falls back.
   */
  static #relayOpener({
    repositories,
    baseHost,
    navigateFallback,
  }: {
    repositories: LangyRepositories;
    baseHost: string;
    navigateFallback: LangyNavigateFallbackService;
  }): OpenLangyRelay {
    return (conversations) =>
      RedisLangyTurnRelayRepository.create({
        conversations,
        buffer: repositories.tokenBuffer.open(),
        frameDedup: repositories.frameDedup,
        handoff: repositories.turnHandoff,
        resourceLinks: repositories.resourceLinks,
        resolveResourceUrl: async (navigate) => {
          const resolution = await navigateFallback.resolveUrl(navigate);
          return resolution.outcome === "resolved" ? resolution.url : null;
        },
        baseHost,
        logger: relayLogger,
      });
  }

  /** langy_conversation_processing as this role registers it: the worker folds, the api sends. */
  conversationPipeline({
    participation,
  }: {
    participation: EventingParticipation;
  }): LangyConversationDefinition {
    if (participation === "produce") {
      return RedisLangyConversationProducerRepository.create({ processName: "langy" }).build();
    }
    return this.dependencies.conversationProcessing.buildProcessing();
  }

  /** The registration's senders, handed to every write and to the pipeline's own effects. */
  connectConversationCommands(commands: Readonly<Record<string, unknown>>): void {
    const senders = this.dependencies.conversationCommands;
    senders.connect(commands);
    this.dependencies.conversationProcessing.connectCommands({
      failAgentResponse: (data) => senders.failAgentResponse(data),
      generateConversationTitle: (data) => senders.generateConversationTitle(data),
    });
  }

  /**
   * Hands the conversation reads the pipeline's own event log. Only a draining role calls
   * it: a turn's settlement is read from that log, and a sending role's log refuses reads.
   */
  connectConversationEventLog(read: PriorEventsRead): void {
    this.dependencies.conversationEvents.connect(read);
  }

  /** The pipeline `langy_guided_onboarding` registers, built once by {@link create}. */
  guidedOnboardingPipeline(): LangyGuidedOnboardingPipeline {
    return this.dependencies.guidedOnboarding.pipeline;
  }

  /** Binds the built pipeline's own senders. */
  connectGuidedOnboardingCommands(commands: EventingCommands<LangyGuidedOnboardingPipeline>): void {
    this.dependencies.guidedOnboarding.senders.commands = commands;
  }

  /**
   * The pipeline `langy_maintenance` registers (ADR-144): a new project's
   * virtual key, minted from project's created fact.
   */
  maintenanceEventingPipeline(): StaticPipelineDefinition<never> {
    return buildLangyMaintenancePipeline({
      virtualKeyProvisioning: this.dependencies.virtualKeyProvisioning,
      ciFollowUps: this.dependencies.ciFollowUps,
      turnCosts: this.dependencies.turnCosts,
    });
  }

  /** The confirmation gate the process's REST host asks before a Langy key's delete runs. */
  get deleteConfirmations(): LangyDeleteConfirmationService {
    return this.dependencies.deleteConfirmations;
  }

  get internalDoor(): RestIdentity {
    return this.dependencies.internalDoor;
  }

  readonly #internal: LangyInternalService;
  readonly #setupSkills = SetupSkillsService.create();

  private constructor(private readonly dependencies: LangyAppDependencies) {
    this.#internal = LangyInternalService.create(
      dependencies.langy,
      LangyRestMetricsOtelService.create(),
    );
  }

  getRestCaller(
    input: langyContractModule.LangyRestCallerInput,
  ): Promise<langyContractModule.LangyRestCaller> {
    return this.dependencies.callers.getCaller(input);
  }

  listUiActions(
    input: langyContractModule.LangyKeyCaller,
  ): Promise<langyContractModule.LangyUiActionsListed> {
    return this.dependencies.uiActionDoor.list(input);
  }

  dispatchUiAction(
    input: langyContractModule.LangyUiActionDispatchInput,
  ): Promise<langyContractModule.LangyUiActionDispatched> {
    return this.dependencies.uiActionDoor.dispatch(input);
  }

  getRestActor(input: { userId: string }): Promise<LangyCredentialSession> {
    return this.dependencies.callers.getActor(input);
  }

  getLocalCaller(
    input: langyContractModule.LangyKeyCaller,
  ): Promise<langyContractModule.LangyLocalCaller> {
    return this.dependencies.callers.getLocalCaller(input);
  }

  getLocalWorkspace(
    input: langyContractModule.LangyLocalConversationInput,
  ): Promise<langyContractModule.WorkspaceStatus> {
    return this.dependencies.localWorker.getWorkspace(input);
  }

  createLocalControlRequest(
    input: langyContractModule.LangyLocalConversationInput,
  ): Promise<langyContractModule.CreateControlRequestResponse> {
    return this.dependencies.localWorker.createControlRequest(input);
  }

  startLocalCall(
    input: langyContractModule.LangyLocalStartCallInput,
  ): Promise<langyContractModule.StartCallResponse> {
    return this.dependencies.localWorker.startCall(input);
  }

  getLocalCallAnswer(
    input: langyContractModule.LangyLocalCallInput,
  ): Promise<langyContractModule.PollCallResponse> {
    return this.dependencies.localWorker.getCallAnswer(input);
  }

  cancelLocalCall(
    input: langyContractModule.LangyLocalCallInput,
  ): Promise<langyContractModule.LangyLocalCallCancelled> {
    return this.dependencies.localWorker.cancelCall(input);
  }

  startLocalWait(
    input: langyContractModule.LangyLocalStartWaitInput,
  ): Promise<langyContractModule.StartWaitResponse> {
    return this.dependencies.localWorker.startWait(input);
  }

  getLocalWaitAnswer(
    input: langyContractModule.LangyLocalWaitInput,
  ): Promise<langyContractModule.PollWaitResponse> {
    return this.dependencies.localWorker.getWaitAnswer(input);
  }
  listLocalControlRequests(
    input: langyContractModule.LangyControlOwnerInput,
  ): Promise<langyContractModule.ListControlRequestsResponse> {
    return this.dependencies.localControlTerminal.listRequests(input);
  }

  approveLocalControlRequest(
    input: langyContractModule.LangyControlRequestInput,
  ): Promise<langyContractModule.ApproveControlRequestResponse> {
    return this.dependencies.localControlTerminal.approveRequest(input);
  }

  cancelLocalControlRequest(
    input: langyContractModule.LangyControlRequestInput,
  ): Promise<langyContractModule.LangyControlRequestCancelled> {
    return this.dependencies.localControlTerminal.cancelRequest(input);
  }

  ingestInternalTurnResult(input: langyContractModule.LangyTurnResultInput): Promise<{
    status: "accepted";
  }> {
    return this.#internal.ingestTurnResult(input);
  }

  revokeInternalCredentials(input: { apiKeyId: string; projectId: string }): Promise<{
    outcome: "revoked" | "already_revoked";
  }> {
    return this.#internal.revokeCredentials(input);
  }

  receiveInternalFrames(body: ReadableStream<Uint8Array> | null): Promise<RelayTally> {
    return this.#internal.receiveFrames(body);
  }

  /** What the local doors reach beyond `LangyApi`. */
  verifyLocalControlSessionKey(presented: SessionKeyPresented): Promise<LocalControlKeyHolder> {
    return this.dependencies.longPoll.verifySessionKey(presented);
  }

  registerLocalControlSession(input: LangyControlRegisterInput): Promise<LangyControlRegistered> {
    return this.dependencies.longPoll.register(input);
  }

  pollLocalControlSession(input: LangyControlPollInput): Promise<{ frames: PlatformFrame[] }> {
    return this.dependencies.longPoll.poll(input);
  }

  postLocalControlFrames(input: LangyControlFramesInput): Promise<{ accepted: number }> {
    return this.dependencies.longPoll.frames(input);
  }

  acceptLocalControlConnection(
    connection: ProtocolConnection,
    opened: LocalControlConnectionOpened,
  ): Promise<void> {
    return this.dependencies.sockets.accept(connection, opened);
  }

  get localControl(): LangyLocalControl {
    return this.dependencies.localControl;
  }

  /** The rows this application persists outside its own event log. */
  get repositories(): LangyRepositories {
    return this.dependencies.repositories;
  }

  /**
   * The service itself, for the paths that are not a Langy door. Everything below serves a
   * person looking at a conversation.
   */
  get langyService(): LangyService {
    return this.dependencies.langy;
  }

  findEgressAllowlist(input: { projectId: string }): Promise<LangyEgressAllowlist | null> {
    return this.dependencies.langy.findEgressAllowlist(input);
  }

  openRelayConnection(): LangyRelayConnection {
    return this.dependencies.langy.openRelayConnection();
  }

  getPage(input: LangyGetPageInput): Promise<LangyConversationListPage> {
    return this.dependencies.langy.getPage(input);
  }

  getEventsAfter(input: LangyGetEventsAfterInput): Promise<LangyConversationEventPage> {
    return this.dependencies.langy.getEventsAfter(input);
  }

  findByIdVisible(input: LangyFindByIdVisibleInput): Promise<LangyConversationDetail | null> {
    return this.dependencies.langy.findByIdVisible(input);
  }

  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<LangyUsageCount> {
    return this.dependencies.langy.countUsage(input);
  }

  findTurnOutcomeCounts(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<LangyTurnOutcomeCounts> {
    return this.dependencies.langy.findTurnOutcomeCounts(input);
  }

  getTurnFacts(input: { projectId: string; conversationId: string }): Promise<LangyTurnFacts[]> {
    return this.dependencies.langy.getTurnFacts(input);
  }

  getSetupSkillPrompt(input: { projectId: string; skill: string }): Promise<{ body: string }> {
    return this.#setupSkills.getPrompt(input);
  }

  getAllByConversation(input: LangyGetAllByConversationInput): Promise<LangyMessageRow[]> {
    return this.dependencies.langy.getAllByConversation(input);
  }

  deleteById(input: LangyDeleteByIdInput): Promise<boolean> {
    return this.dependencies.langy.deleteById(input);
  }

  updateById(input: LangyUpdateByIdInput): Promise<LangyConversationDetail> {
    return this.dependencies.langy.updateById(input);
  }

  forkById(input: LangyForkByIdInput): Promise<{
    conversation: LangyConversationDetail;
  }> {
    return this.dependencies.langy.forkById(input);
  }

  /**
   * Counted before anything dispatches: one turn is agent work the project
   * pays for, so the project's window is spent here and an over-limit caller
   * never reaches the engine.
   */
  async startConversationTurn(input: langyContractModule.LangyStartConversationTurnInput): Promise<{
    conversationId: string;
    turnId: string;
  }> {
    await this.dependencies.turnBounds.assertTurnWithinBounds({ projectId: input.projectId });

    return this.dependencies.langy.startConversationTurn(input);
  }

  /** Counted against its own window, apart from the one chat turns start under. */
  startUnattendedTurn(input: langyContractModule.LangyStartUnattendedTurnInput): Promise<{
    conversationId: string;
    turnId: string;
  }> {
    return this.dependencies.unattendedTurns.start(input);
  }

  postAsMember(
    input: langyContractModule.LangyPostAsMemberInput,
  ): Promise<langyContractModule.LangyPostAsMemberResult> {
    return this.dependencies.memberPosts.post(input);
  }

  /** A `Prefer: wait` hold borrows its own blocking connection and gives it back on release. */
  awaitTurnSettlement(input: LangyTurnSettlementWaitInput): Promise<LangyTurnSettlementWait> {
    const { repositories } = this.dependencies;

    return LangyTurnSettlementWaiterService.create().awaitTurnSettlement({
      ...input,
      langy: this.dependencies.langy,
      openBuffer: () => repositories.tokenBuffer.openBlocking(),
    });
  }

  warmConversationWorker(input: LangyWarmConversationWorkerInput): Promise<{
    conversationId: string | null;
    warmed: boolean;
  }> {
    return this.dependencies.langy.warmConversationWorker(input);
  }

  findModelsAllowedForProject(projectId: string): Promise<string[] | null> {
    return this.dependencies.langy.findModelsAllowedForProject(projectId);
  }

  revokeWorkerSessionKey(
    input: LangyRevokeWorkerSessionKeyInput,
  ): Promise<"revoked" | "already_revoked" | "not_found" | "refused"> {
    return this.dependencies.langy.revokeWorkerSessionKey(input);
  }

  turnExists(input: LangyTurnExistsInput): Promise<boolean> {
    return this.dependencies.langy.turnExists(input);
  }

  findTurnSource(
    input: langyContractModule.LangyFindTurnSourceInput,
  ): Promise<langyContractModule.LangyTurnSource[]> {
    return this.dependencies.langy.findTurnSource(input);
  }

  findTurnCost(
    input: langyContractModule.LangyFindTurnCostInput,
  ): Promise<langyContractModule.LangyTurnCost[]> {
    return this.dependencies.langy.findTurnCost(input);
  }

  ingestAgentTurnResult(input: langyContractModule.LangyTurnResultInput): Promise<void> {
    return this.dependencies.langy.ingestAgentTurnResult(input);
  }

  findRunToken(input: LangyFindRunTokenInput): Promise<string | null> {
    return this.dependencies.langy.findRunToken(input);
  }

  recordToolCallStarted(input: LangyRecordToolCallStartedInput): Promise<void> {
    return this.dependencies.langy.recordToolCallStarted(input);
  }

  recordToolCallCompleted(input: LangyRecordToolCallCompletedInput): Promise<void> {
    return this.dependencies.langy.recordToolCallCompleted(input);
  }

  recordTurnHandoff(input: LangyRecordTurnHandoffInput): Promise<void> {
    return this.dependencies.langy.recordTurnHandoff(input);
  }

  recordPlanUpdated(input: LangyRecordPlanUpdatedInput): Promise<void> {
    return this.dependencies.langy.recordPlanUpdated(input);
  }

  /** Writes one line into the transcript without starting a turn (ADR-129). */
  recordUserMessage(input: {
    projectId: string;
    conversationId: string;
    userId: string;
    parts: LangyMessagePart[];
    role?: LangyMessageRole;
  }): Promise<{ messageId: string }> {
    return this.dependencies.langy.recordUserMessage(input);
  }

  /** Every card and connection state for one conversation, off the durable record (ADR-129). */
  getLocalRecord(input: {
    projectId: string;
    conversationId: string;
    userId: string;
  }): Promise<LangyLocalRecord> {
    return this.dependencies.langy.getLocalRecord(input);
  }

  /** The conversation spine, raising the feature's not-found when it is not visible. */
  getById(input: {
    id: string;
    projectId: string;
    userId: string;
  }): Promise<LangyConversationDetail> {
    return this.dependencies.langy.getById(input);
  }

  /** Whether the panel should ask for feedback under the latest answer. */
  shouldAskFeedback(input: {
    userId: string;
    conversationId: string;
    assistantAnswerCount: number;
  }): Promise<boolean> {
    return this.dependencies.langy.shouldAskFeedback(input);
  }

  /** Starts the quiet period: showing the feedback card counts as asking. */
  markFeedbackShown(input: { userId: string; conversationId: string }): Promise<void> {
    return this.dependencies.langy.markFeedbackShown(input);
  }

  /** Records the durable stopped terminal for an in-flight turn. Idempotent. */
  stopTurn(input: {
    projectId: string;
    conversationId: string;
    turnId: string;
    userId: string;
  }): Promise<void> {
    return this.dependencies.langy.stopTurn(input);
  }

  // -- the panel's procedures -------------------------------------------------

  listConversations(
    input: LangyPanelCall<typeof langyListInputSchema>,
  ): Promise<LangyConversationListPageDto> {
    return this.dependencies.panelConversations.listConversations(input);
  }

  getConversationEventsAfter(
    input: LangyPanelCall<typeof langyEventsAfterInputSchema>,
  ): Promise<LangyConversationEventPageDto> {
    return this.dependencies.panelConversations.getConversationEventsAfter(input);
  }

  findVisibleConversationDetails(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<LangyConversationDetailDto[]> {
    return this.dependencies.panelConversations.findVisibleConversationDetails(input);
  }

  getConversationMessages(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<LangyConversationMessagesDto> {
    return this.dependencies.panelConversations.getConversationMessages(input);
  }

  archiveConversation(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<{ success: boolean }> {
    return this.dependencies.panelConversations.archiveConversation(input);
  }

  createAttachmentUpload(input: LangyAttachmentUploadInput): Promise<LangyAttachmentUpload> {
    return this.dependencies.attachments.createUpload(input);
  }

  confirmAttachmentUpload(input: LangyAttachmentConfirmInput): Promise<LangyAttachment> {
    return this.dependencies.attachments.confirmUpload(input);
  }

  renameConversation(
    input: LangyPanelCall<typeof langyRenameInputSchema>,
  ): Promise<LangyConversationDetailDto> {
    return this.dependencies.panelConversations.renameConversation(input);
  }

  forkConversation(
    input: LangyPanelCall<typeof langyForkInputSchema>,
  ): Promise<LangyConversationDetailDto> {
    return this.dependencies.panelConversations.forkConversation(input);
  }

  createConversationTurn(
    input: LangyPanelCall<typeof langyPanelCreateConversationInputSchema>,
  ): Promise<{ conversationId: string; turnId: string }> {
    return this.dependencies.panelConversations.createConversationTurn(input);
  }

  continueConversationTurn(
    input: LangyPanelCall<typeof langyContinueConversationInputSchema>,
  ): Promise<{ conversationId: string; turnId: string }> {
    return this.dependencies.panelConversations.continueConversationTurn(input);
  }

  stopPanelTurn(
    input: LangyPanelCall<typeof langyStopTurnPanelInputSchema>,
  ): Promise<{ stopped: boolean }> {
    return this.dependencies.panelConversations.stopPanelTurn(input);
  }

  warmPanelWorker(
    input: LangyPanelCall<typeof langyWarmWorkerInputSchema>,
  ): Promise<{ conversationId: string | null; warmed: boolean }> {
    return this.dependencies.panelConversations.warmPanelWorker(input);
  }

  getModelsAllowed(
    input: LangyPanelCall<typeof langyProjectInputSchema>,
  ): Promise<{ modelsAllowed: string[] | null }> {
    return this.dependencies.panelConversations.getModelsAllowed(input);
  }

  getTeamAccess(
    input: LangyPanelCall<typeof langyProjectInputSchema>,
  ): Promise<LangyTeamAccessDto> {
    return this.dependencies.panelConversations.getTeamAccess(input);
  }

  recordFeedback(input: LangyPanelCall<typeof langyRecordFeedbackInputSchema>): Promise<void> {
    return this.dependencies.panelConversations.recordFeedback(input);
  }

  markFeedbackPromptShown(
    input: LangyPanelCall<typeof langyFeedbackPromptShownInputSchema>,
  ): Promise<void> {
    return this.dependencies.panelConversations.markFeedbackPromptShown(input);
  }

  watchConversationUpdates(
    input: LangyPanelCall<typeof langyProjectInputSchema> & { signal?: AbortSignal },
  ): AsyncIterable<z.infer<typeof langyConversationUpdateFrameSchema>> {
    return this.dependencies.panelConversations.watchConversationUpdates(input);
  }

  watchTurnStream(
    input: LangyPanelCall<typeof langyTurnStreamInputSchema> & { signal?: AbortSignal },
  ): AsyncIterable<LangyStreamFrame> {
    return this.dependencies.panelTurnStream.watchTurnStream(input);
  }

  getPanelLocalRecord(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<LangyLocalRecord> {
    return this.dependencies.panelLocal.getPanelLocalRecord(input);
  }

  getPanelLocalWorkspace(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<z.infer<typeof langyLocalWorkspaceStatusSchema>> {
    return this.dependencies.panelLocal.getPanelLocalWorkspace(input);
  }

  getCodeAccessPreference(
    input: LangyPanelCall<typeof langyProjectInputSchema>,
  ): Promise<{ preference: "github" | null }> {
    return this.dependencies.panelLocal.getCodeAccessPreference(input);
  }

  setCodeAccessPreference(
    input: LangyPanelCall<typeof langySetCodeAccessPreferenceInputSchema>,
  ): Promise<{ preference: "github" | null }> {
    return this.dependencies.panelLocal.setCodeAccessPreference(input);
  }

  claimUiAction(
    input: LangyPanelCall<typeof langyClaimUiActionInputSchema>,
  ): Promise<{ isClaimed: boolean }> {
    return this.dependencies.panelConversations.claimUiAction(input);
  }

  completeUiAction(
    input: LangyPanelCall<typeof langyCompleteUiActionInputSchema>,
  ): Promise<{ isAccepted: boolean }> {
    return this.dependencies.panelConversations.completeUiAction(input);
  }

  answerLocalPermission(
    input: LangyPanelCall<typeof langyAnswerLocalPermissionInputSchema>,
  ): Promise<{ answered: true }> {
    return this.dependencies.panelLocal.answerLocalPermission(input);
  }

  answerLocalQuestion(
    input: LangyPanelCall<typeof langyAnswerQuestionInputSchema>,
  ): Promise<{ answered: true }> {
    return this.dependencies.panelLocal.answerLocalQuestion(input);
  }

  setLocalPolicy(
    input: LangyPanelCall<typeof langySetLocalPolicyInputSchema>,
  ): Promise<{ skipPermissions: boolean }> {
    return this.dependencies.panelLocal.setLocalPolicy(input);
  }

  disconnectLocalWorkspace(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<{ disconnected: boolean }> {
    return this.dependencies.panelLocal.disconnectLocalWorkspace(input);
  }

  renewLocalControlRequest(
    input: LangyPanelCall<typeof langyPanelConversationInputSchema>,
  ): Promise<{ expiresAt: string }> {
    return this.dependencies.panelLocal.renewLocalControlRequest(input);
  }

  getEgressState(
    input: LangyPanelCall<typeof langyEgressGetInputSchema>,
  ): Promise<z.infer<typeof langyEgressStateSchema>> {
    return this.dependencies.panelEgress.getEgressState(input);
  }

  setEgressState(
    input: LangyPanelCall<typeof langyEgressSetInputSchema>,
  ): Promise<z.infer<typeof langyEgressStateSchema>> {
    return this.dependencies.panelEgress.setEgressState(input);
  }

  getMirrorSettings(): LangyMirrorSettings {
    return { projectId: this.dependencies.mirrorProjectId ?? null };
  }
}
