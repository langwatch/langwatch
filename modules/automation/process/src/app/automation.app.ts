import { AnalyticsApi, type LangWatchQLStatementSaver } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
/**
 * The automation feature's application: the one typed thing all five of its
 * doors are given, so one operation serves a browser, an API key and a job.
 * @see adrs/001-automation-service-boundary.md
 */
import {
  automationBrowserConfig,
  automationServerConfig,
  AutomationApi as AutomationApiToken,
  InvalidUnsubscribeTokenError,
  UnsubscribeLinkInvalidError,
  UnsubscribeRateLimitedError,
  type AutomationApi,
  type AutomationApiCreateInput,
  type AutomationApiListSlackChannelsInput,
  type AutomationApiPreviewMatchedEmailInput,
  type AutomationApiTestFireInput,
  type AutomationEmailPreview,
  type AutomationApiToggleTriggerInput,
  type AutomationApiDeactivateProjectTriggersInput,
  automationApiDeactivateProjectTriggersInputSchema,
  type AutomationApiUpdateTriggerFiltersInput,
  type AutomationApiUpsertInput,
  type AutomationApiCopyFollowUpActionsInput,
  type AutomationApiDescribeQueryInput,
  type AutomationApiPreviewQueryMatchesInput,
  type AutomationFollowUpPrivacy,
  type TriggerMatchPreview,
  type AutomationApiSaveFollowUpActionsInput,
  type TriggerQueryDescription,
  type AutomationApiFireHistoryInput,
  type AutomationApiTriggerScope,
  type NextFiring,
  type TriggerLatestEvaluation,
  type AutomationRestCreateInput,
  type AutomationRestUpdateInput,
  type TriggerFirePage,
  type AutomationAction,
  type AutomationAuthor,
  type AutomationTestFireAuthor,
  type UnsubscribeChannel,
  type AutomationListRow,
  type PublicTrigger,
  type AutomationPersistCapCount,
  type AutomationServerConfig,
  type CreateTriggerCommand,
  type CustomGraphNameRef,
  type EmailSuppression,
  type EmailSuppressionPage,
  type EmailSuppressionPageInput,
  type EmailSuppressionRow,
  type OperatorReportSchedule,
  type ReportSchedule,
  type SlackChannelListing,
  type TestFireInput,
  type TestFireResult,
  type TestFireTemplateDraft,
  type Trigger,
  type TriggerFire,
  type TriggerFireStats,
  type UnsubscribeView,
  type UpdateTriggerCommand,
  type WebhookDeliveryRow,
  type AutomationUsageCount,
  type AutomationEvaluationAlertFire,
  type AutomationEvaluationAlertFireQuery,
  type AutomationTriggerSentRetention,
} from "@langwatch/automation-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { EventingCommands, ProcessStore, RetentionPolicyResolver } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import type { ResolvedTokens } from "@langwatch/module";
import {
  MonitorApi,
  type Monitor,
  type MonitorApi as MonitorApiContract,
} from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { sessionSecret } from "@langwatch/secrets";
import { SlackApi } from "@langwatch/slack-contract";
import { nowInstant, type Instant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WebhookApi } from "@langwatch/webhook-contract";

import type { AutomationGraphNotifier } from "../channels/automation-graph-alert.channel.ts";
import type { AutomationNotificationDelivery } from "../channels/automation-notification-delivery.channel.ts";
import type { AutomationRunawayNotice } from "../channels/automation-runaway-notice.channel.ts";
import type { AutomationTestFire } from "../channels/automation-test-fire.channel.ts";
import type { AutomationChannels } from "../channels/automation.channels.ts";
import { SlackWebApiDeliveryChannel } from "../channels/slack/slack.web-api-delivery.channel.ts";
import { OutboxAutomationAuditSink } from "../eventing/automation-audit.intent.ts";
import type { AutomationMicrobatchPipeline } from "../eventing/automation-microbatch.pipeline.ts";
import type { AutomationTraceErasurePipeline } from "../eventing/automation-trace-erasure.pipeline.ts";
import {
  createAutomationsPipeline,
  type AutomationsPipeline,
} from "../eventing/automation.pipeline.ts";
import type { AutomationScheduledIntent } from "../eventing/graph-alert-sweep.intent.ts";
import type { ReportDispatcher } from "../eventing/report-schedule.intent.ts";
import type { AutomationSettlementExecutor } from "../eventing/trigger-settlement.intent.ts";
import { BatchAlertService } from "../features/batch-alert/services/batch-alert.service.ts";
import { FollowUpVariablePrivacyService } from "../features/dataset-rows/services/follow-up-variable-privacy.service.ts";
import { TriggerQueryRowsService } from "../features/dataset-rows/services/trigger-query-rows.service.ts";
import type { AutomationDispatchError } from "../features/graph-alert/services/automation-graph-activity.service.ts";
import { AutomationGraphAlertNotifierService } from "../features/graph-alert/services/automation-graph-alert-notifier.service.ts";
import { GraphTriggerHeartbeatService } from "../features/graph-alert/services/graph-trigger-heartbeat.service.ts";
import { AutomationGraphService } from "../features/graph-alert/services/trigger-graph.service.ts";
import { TriggerLabelRemovalService } from "../features/label/services/trigger-label-removal.service.ts";
import { AutomationMicrobatchClockService } from "../features/microbatch/services/automation-microbatch-clock.service.ts";
import { AutomationMicrobatchQueueService } from "../features/microbatch/services/automation-microbatch-queue.service.ts";
import { AutomationMicrobatchRunService } from "../features/microbatch/services/automation-microbatch-run.service.ts";
import { AutomationQueryRefusalLateService } from "../features/query-refusal/services/automation-query-refusal-late.service.ts";
import { AutomationQueryRefusalService } from "../features/query-refusal/services/automation-query-refusal.service.ts";
import { ReportDispatcherService } from "../features/report/services/report-dispatcher.service.ts";
import { ReportScheduleService } from "../features/report/services/report-schedule.service.ts";
import { AutomationMatchRecordMetricsService } from "../features/runaway/services/automation-match-record-metrics.service.ts";
import { AutomationNextStepService } from "../features/runaway/services/automation-next-step.service.ts";
import { AutomationRunawayMetricsOtelService } from "../features/runaway/services/automation-runaway-metrics-otel.service.ts";
import { AutomationRunawayUncontainedService } from "../features/runaway/services/automation-runaway-uncontained.service.ts";
import { AutomationRunawayService } from "../features/runaway/services/automation-runaway.service.ts";
import { AutomationEmailCapService } from "../features/runaway/services/email-cap.service.ts";
import { PersistActionWriterService } from "../features/runaway/services/persist-action-writer.service.ts";
import { AutomationPersistActionService } from "../features/runaway/services/persist-action.service.ts";
import { AutomationPersistCapService } from "../features/runaway/services/persist-cap.service.ts";
import {
  RunawayContainmentService,
  type AutomationRunawaySignals,
} from "../features/runaway/services/runaway-containment.service.ts";
import { AutomationDispatchErrorsService } from "../features/settlement/services/automation-dispatch-errors.service.ts";
import { AutomationSettlementBreachLateService } from "../features/settlement/services/automation-settlement-breach-late.service.ts";
import { AutomationSettlementBreachLoggedService } from "../features/settlement/services/automation-settlement-breach-logged.service.ts";
import { AutomationSettlementLedgerService } from "../features/settlement/services/automation-settlement-ledger.service.ts";
import { AutomationSettlementMatchConfirmationService } from "../features/settlement/services/automation-settlement-match-confirmation.service.ts";
import { AutomationSettlementObservabilityService } from "../features/settlement/services/automation-settlement-observability.service.ts";
import { AutomationTriggerMatchDispatcherService } from "../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import { AutomationSettlementDispatchService } from "../features/settlement/services/trigger-settlement-dispatch.service.ts";
import {
  AutomationSlackClaimReconcileService,
  type SlackClaimReconcileCounts,
  type SlackClaimReconcileInput,
} from "../features/slack/services/automation-slack-claim-reconcile.service.ts";
import { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";
import { AutomationSlackDirectoryUnavailableService } from "../features/slack/services/automation-slack-directory-unavailable.service.ts";
import { SlackConnectionMigrationService } from "../features/slack/services/slack-connection-migration.service.ts";
import { SlackDestinationService } from "../features/slack/services/slack-destination.service.ts";
import { ValueAlertDeliveryService } from "../features/value-alert/services/value-alert-delivery.service.ts";
import { ValueAlertEvaluatorService } from "../features/value-alert/services/value-alert-evaluator.service.ts";
import { ValueAlertSweepService } from "../features/value-alert/services/value-alert-sweep.service.ts";
import { SlackConnectionMigration } from "../migrations/legacy-import.slack-connection.migration.ts";
import type { AutomationPersistCapRepository } from "../repositories/automation-persist-cap.repository.ts";
import type { AutomationRunawayRepository } from "../repositories/automation-runaway.repository.ts";
import type {
  AutomationRepositories,
  AutomationClock,
} from "../repositories/automation.repositories.ts";
import { MemoryAutomationEmailCapRepository } from "../repositories/memory/memory.automation-email-cap.repository.ts";
import type { TriggerSentRetentionRepository } from "../repositories/trigger-sent-retention.repository.ts";
import { automationPlatformUrl } from "../rules/automation-platform-url.rules.ts";
import { AutomationAuditSinkService } from "../services/automation-audit-sink.service.ts";
import { AutomationAuthoringService } from "../services/automation-authoring.service.ts";
import { AutomationEvaluationSubscriberService } from "../services/automation-evaluation-subscriber.service.ts";
import { AutomationEvaluationTriggerFilterService } from "../services/automation-evaluation-trigger-filter.service.ts";
import { AutomationFollowUpActionsService } from "../services/automation-follow-up-actions.service.ts";
import { AutomationNotificationDeliveryUnavailableService } from "../services/automation-notification-delivery-unavailable.service.ts";
import { AutomationNotificationDeliveryService } from "../services/automation-notification-delivery.service.ts";
import { AutomationOpsReadsService } from "../services/automation-ops-reads.service.ts";
import {
  AutomationOwnerHoldService,
  type AutomationHoldAuthorization,
  type AutomationHolds,
} from "../services/automation-owner-hold.service.ts";
import { AutomationProviderRegistryService } from "../services/automation-provider-registry.service.ts";
import { AutomationPublicApiService } from "../services/automation-public-api.service.ts";
import {
  AutomationRulesService,
  type AutomationProjectIdentity,
} from "../services/automation-rules.service.ts";
import { AutomationScheduledIntentsService } from "../services/automation-scheduled-intents.service.ts";
import { AutomationSlackClaimService } from "../services/automation-slack-claim.service.ts";
import { AutomationTemplateService } from "../services/automation-template.service.ts";
import { AutomationTestFireService } from "../services/automation-test-fire.service.ts";
import { AutomationTraceErasureService } from "../services/automation-trace-erasure.service.ts";
import { AutomationTraceFilterCompilerService } from "../services/automation-trace-filter-compiler.service.ts";
import { AutomationTraceTriggerCatalogueService } from "../services/automation-trace-trigger-catalogue.service.ts";
import { AutomationUpsertService } from "../services/automation-upsert.service.ts";
import {
  type AutomationWebhookStoredParams,
  AutomationWebhookSecretsService,
} from "../services/automation-webhook-secrets.service.ts";
import { AutomationService, type AutomationLogger } from "../services/automation.service.ts";
import { DatasetTraceMapperService } from "../services/dataset-trace-mapper.service.ts";
import { TriggerFilterValidationService } from "../services/trigger-filter-validation.service.ts";
import { TriggerFollowUpLifecycleService } from "../services/trigger-follow-up-lifecycle.service.ts";
import {
  TriggerJsonTextUnwrapService,
  type TriggerJsonTextCounts,
  type TriggerJsonTextUnwrapInput,
} from "../services/trigger-json-text-unwrap.service.ts";
import { TriggerLatestEvaluationService } from "../services/trigger-latest-evaluation.service.ts";
import { TriggerMatchPreviewService } from "../services/trigger-match-preview.service.ts";
import { TriggerMonitorGateService } from "../services/trigger-monitor-gate.service.ts";
import { TriggerQueryFlagService } from "../services/trigger-query-flag.service.ts";
import {
  TriggerQueryMigrationService,
  type TriggerQueryMigrationCheckpoint,
  type TriggerQueryMigrationCounts,
} from "../services/trigger-query-migration.service.ts";
import {
  TriggerQueryService,
  type TriggerSwitchOnCheck,
} from "../services/trigger-query.service.ts";
import {
  HmacUnsubscribeTokenAdapter,
  type UnsubscribeTokenVerifier,
} from "../services/unsubscribe-token.service.ts";

const logger = createLogger("langwatch:automation");

export type { AutomationWebhookStoredParams };

// ---------------------------------------------------------------------------
// The technical ports the process supplies: an HTTP client, a
// query compiler, a counter and an audit ledger, all owned by the deployment.
// ---------------------------------------------------------------------------

/**
 * One `safeParse` outcome, described structurally rather than as a zod type:
 * the schema comes from the process's provider registry, which is compiled
 * against its own copy of zod.
 */
type AutomationActionParamsParse =
  | Readonly<{ success: true; data: unknown }>
  | Readonly<{
      success: false;
      error: Readonly<{
        issues: readonly Readonly<{ message: string; path: readonly PropertyKey[] }>[];
      }>;
    }>;

/** The per-action `actionParams` parser the process's provider registry owns. */
export interface AutomationActionParamsSchema {
  safeParse(value: unknown): AutomationActionParamsParse;
}

/** Every automation channel's at-rest secret handling, sealed and opened by the triggers. */
export interface AutomationProviderSecrets {
  /** The authoritative `actionParams` shape for one action. */
  actionParamsSchemaFor(action: AutomationAction): AutomationActionParamsSchema;
  /**
   * Wire params in their at-rest shape: secrets encrypted, kept sentinels
   * resolved against the saved row. Throws `HandledError` subclasses for the
   * author-facing failures.
   */
  persistActionParamsFor(
    action: AutomationAction,
    args: Readonly<{ incoming: Record<string, unknown>; loadExisting: () => Promise<unknown> }>,
  ): Promise<unknown>;
  /** Stored params with every secret stripped, for a row on its way out. */
  redactActionParamsFor(action: AutomationAction, params: unknown): unknown;
  /** The stored webhook header values in the clear, by header name. */
  decryptWebhookHeaders(stored: AutomationWebhookStoredParams): Record<string, string>;
  /** The stored webhook signing secrets in the clear, newest first. */
  decryptWebhookSigningSecrets(stored: AutomationWebhookStoredParams): readonly string[];
}

/**
 * The Slack conversations a bot token can see, through the process's own
 * SSRF-checked HTTP client.
 */
export interface AutomationSlackDirectory {
  list(token: string): Promise<SlackChannelListing>;
}

/**
 * Compiles a trace-filter query, throwing when it cannot be parsed. A dry run:
 * an unparseable query is refused with author feedback here rather than failing
 * closed - matching nothing - at dispatch time.
 */
export interface AutomationTraceFilterCompiler {
  assertCompiles(input: Readonly<{ query: string; projectId: string }>): void;
}

/**
 * The process's per-key fixed-window counter. Hygiene on the test-fire button,
 * the outbound-flood cap on the webhook channel (ADR-040 §4) and the throttle
 * on the unauthenticated unsubscribe pair (ADR-031).
 */
export interface AutomationCallCounter {
  count(
    input: Readonly<{ key: string; windowSeconds: number; max: number }>,
  ): Promise<Readonly<{ allowed: boolean; resetAt: number }>>;
}

/** Where a read of customer email addresses is written down. */
export interface AutomationAuditSink {
  record(
    entry: Readonly<{
      userId: string;
      projectId: string;
      action: string;
      args?: unknown;
    }>,
  ): Promise<void>;
}

export type AutomationInfrastructure = Readonly<{
  verifier: UnsubscribeTokenVerifier;
  clock: AutomationClock;
  notifier: AutomationGraphNotifier;
  logger: AutomationLogger;
  slackDestinations: SlackDestinationService;
  /** Points a Slack save at a connection and moves its claim (ARCHITECTURE.md §3). */
  slackConnections: AutomationSlackConnectionService;
  dispatchErrors: AutomationDispatchError;
  runaway: AutomationRunawayRepository & AutomationRunawayNotice & AutomationRunawaySignals;
  testFire: AutomationTestFire;
  persistCaps: AutomationPersistCapRepository;
  providers: AutomationProviderSecrets;
  slackChannels: AutomationSlackDirectory;
  traceFilters: AutomationTraceFilterCompiler;
  limits: AutomationCallCounter;
  audit: AutomationAuditSink;
  /** Whether an automation waits for its personal project's owner (ADR-272). */
  holds: AutomationHolds;
  /** The deployment's public origin, for `platformUrl`. Optional: not every install serves REST. */
  publicBaseUrl?: string;
  // Peer APIs are resolved from setup.dependencies; this holds the module's own ports only.
}>;

type AutomationInfrastructureInput = Readonly<{
  /** The deployment's public origin; absent, nothing this process sends can link back. */
  publicBaseUrl: string | undefined;
  slackDestinations: SlackDestinationService;
  slackConnections: AutomationSlackConnectionService;
  notifications: Pick<NotificationService, "sendEmail" | "getMailDelivery">;
  webhooks: Pick<WebhookApi, "sendRequest">;
  channels?: AutomationChannels;
  traces: Pick<TraceApi, "translateTraceFilter">;
  auditLog: AuditLogApi;
  authorization: AutomationHoldAuthorization;
  projects: Pick<ProjectApi, "findOrganizationId" | "findPersonalWorkspaceOwner">;
  verifier: UnsubscribeTokenVerifier;
  /** The key the verifier checks with, so every link this process mails verifies. */
  unsubscribeSigningSecret: string | undefined;
  repositories: Pick<
    AutomationRepositories,
    "triggers" | "suppressions" | "persistCaps" | "callCounter" | "emailCaps"
  >;
  caps: Readonly<{ emailHourlyCap: number; tenantDailyCap: number }>;
  /** The dev switch that lets a webhook automation use http or a port. */
  allowInsecureLocalUrls: boolean;
}>;

/** What settlement sends through: the SAME delivery and ceilings graph alerts spend. */
type AutomationComposedInfrastructure = AutomationInfrastructure &
  Readonly<{
    delivery: AutomationNotificationDelivery;
    emailCaps: AutomationEmailCapService;
  }>;

/** This feature's settlement half, as the pipeline mounts it. */
type AutomationSettlement = Readonly<{
  settlement: AutomationSettlementExecutor;
  scheduledIntents: AutomationScheduledIntent;
  batchAlerts: BatchAlertService;
}>;

/** How often the unauthenticated unsubscribe pair may be asked, per caller. */
const UNSUBSCRIBE_WINDOW_SECONDS = 60;
const UNSUBSCRIBE_RESOLVE_MAX = 30;
const UNSUBSCRIBE_CONFIRM_MAX = 10;

type AutomationDependencies = Readonly<{
  analytics: typeof AnalyticsApi;
  monitors: typeof MonitorApi;
  /** Whether an id a condition keys by is an evaluator's, which a condition cannot select by. */
  evaluators: typeof EvaluatorApi;
  entitlement: typeof EntitlementApi;
  projects: typeof ProjectApi;
  /** The SAME trail every other completed mutation on this process is recorded on. */
  auditLog: typeof AuditLogApi;
  /** The trace summary an evaluation match is confirmed against, and how its query is read. */
  traces: typeof TraceApi;
  /** Settlement's peers: evaluation runs a match is re-checked on, and the two persist writes. */
  evaluations: typeof EvaluationApi;
  datasets: typeof DatasetApi;
  annotations: typeof AnnotationApi;
  /** Who a runaway automation's limit notice reaches: the owner, or a shared project's admins. */
  authorization: typeof AuthzApi;
  /** The addresses those administrators are mailed at. */
  users: typeof UserApi;
  /** Where every mail automation sends goes out; notification writes the envelope. */
  notifications: typeof NotificationService;
  /** The Slack connections a Slack automation delivers through and claims. */
  slack: typeof SlackApi;
  /** Where a webhook action's attempt is sent and logged; webhook owns the log (ADR-167). */
  webhooks: typeof WebhookApi;
  retention: typeof DataRetentionApi;
  /** Whether a project's triggers may hold a query (release_online_evaluations_editor). */
  flags: typeof FeatureFlagApi;
}>;

/** Peers only `create` composes (settlement's and mail's); `fromInfrastructure` never sees them. */
type AutomationSettlementPeer =
  | "datasets"
  | "annotations"
  | "authorization"
  | "users"
  | "notifications"
  | "slack";

/** {@link AutomationDependencies}, resolved to the peer Apps `fromInfrastructure` itself reads. */
type AutomationRuntimeDependencies = Omit<
  ResolvedTokens<AutomationDependencies>,
  AutomationSettlementPeer
>;

type AutomationSetup = FeatureSetup<
  AutomationDependencies,
  AutomationServerConfig,
  never,
  AutomationChannels
> &
  Readonly<{ repositories: AutomationRepositories }>;

/** What the application is composed from, once the process has supplied it. */
interface AutomationAppCollaborators {
  automation: AutomationService;
  monitors: MonitorApiContract;
  rules: AutomationRulesService;
  authoring: AutomationAuthoringService;
  publicApi: AutomationPublicApiService;
  latestEvaluations: TriggerLatestEvaluationService;
  audit: AutomationAuditSink;
  /** What the audit outbox's worker writes to (Alex, Q72). */
  auditLog: AuditLogApi;
  limits: AutomationCallCounter;
  publicBaseUrl: string | undefined;
  evaluations: AutomationEvaluationSubscriberService;
  triggerMatches: AutomationTriggerMatchDispatcherService;
  /** The one-minute micro-batch of triggers only ClickHouse can check (actions.md 6.4). */
  microbatch: AutomationMicrobatchClockService;
  reportSchedules: ReportScheduleService;
  settlement: AutomationSettlement | undefined;
  traceErasure: AutomationTraceErasureService;
  /** Staff investigation reads over sent alerts (ADR-202). */
  opsReads: AutomationOpsReadsService;
  /** An online evaluation's follow-up actions: counted, and deleted with it (actions.md 6.7). */
  followUps: TriggerFollowUpLifecycleService;
  /** Follow-up actions read, saved as a set and copied by the evaluation editor. */
  followUpActions: AutomationFollowUpActionsService;
  followUpPrivacy: FollowUpVariablePrivacyService;
  /** Plans and describes a trigger's query (trigger-query.feature). */
  triggerQueries: TriggerQueryService;
  /** What a run reports a refused query to; settlement's composition binds it. */
  queryRefusals: AutomationQueryRefusalLateService;
  triggerMatchPreviews: TriggerMatchPreviewService;
}

/** The stored row as the operator table renders it: no project id, plus the automation's name. */
function toSuppressionRow(
  row: EmailSuppression & { triggerName: string | null },
): EmailSuppressionRow {
  return {
    id: row.id,
    email: row.email,
    triggerId: row.triggerId,
    triggerName: row.triggerName,
    reason: row.reason,
    createdAt: row.createdAt,
  };
}

export class AutomationModule implements AutomationApi {
  static readonly contract = AutomationApiToken;
  static readonly dependencies = {
    analytics: AnalyticsApi,
    monitors: MonitorApi,
    evaluators: EvaluatorApi,
    entitlement: EntitlementApi,
    projects: ProjectApi,
    auditLog: AuditLogApi,
    traces: TraceApi,
    evaluations: EvaluationApi,
    datasets: DatasetApi,
    annotations: AnnotationApi,
    authorization: AuthzApi,
    users: UserApi,
    /** Where every mail automation sends goes out; notification owns the gateway. */
    notifications: NotificationService,
    /** The Slack connections a Slack automation delivers through and claims. */
    slack: SlackApi,
    /** Sends and logs each webhook action attempt (ADR-167). */
    webhooks: WebhookApi,
    /** Each tenant's retention, which the trigger event rows are stamped with. */
    retention: DataRetentionApi,
    /** Whether a project's triggers may hold a query (release_online_evaluations_editor). */
    flags: FeatureFlagApi,
  };
  static readonly config = automationServerConfig;
  static readonly publicConfig = automationBrowserConfig.project;
  /** Unsubscribe links are signed with auth's session key, as main signed them (§6). */
  static readonly secrets = { unsubscribe: sessionSecret } as const;

  /**
   * Builds this process's own {@link AutomationInfrastructure} from its
   * repositories, peers and config, then composes exactly as
   * {@link AutomationModule.fromInfrastructure} does.
   */
  static create(setup: AutomationSetup): Promise<AutomationModule> {
    return setup.secrets.into(AutomationModule.secrets.unsubscribe, (unsubscribeSigningSecret) => {
      const { slack, projects } = setup.dependencies;
      const { triggers } = setup.repositories;
      const { publicBaseUrl } = setup.config;
      const slackConnections = AutomationSlackConnectionService.create({
        slack,
        projects,
        triggers,
      });
      const infrastructure = AutomationModule.#composeInfrastructure({
        publicBaseUrl,
        slackDestinations: SlackDestinationService.create({ slack, triggers }),
        slackConnections,
        notifications: setup.dependencies.notifications,
        webhooks: setup.dependencies.webhooks,
        channels: setup.channels,
        traces: setup.dependencies.traces,
        auditLog: setup.dependencies.auditLog,
        authorization: setup.dependencies.authorization,
        projects,
        verifier: HmacUnsubscribeTokenAdapter.create({ secret: unsubscribeSigningSecret }),
        unsubscribeSigningSecret,
        repositories: setup.repositories,
        allowInsecureLocalUrls: setup.config.allowInsecureLocalUrls,
        caps: {
          emailHourlyCap: setup.config.emailHourlyCap,
          tenantDailyCap: setup.config.tenantDailyCap,
        },
      });
      const automation = AutomationModule.fromInfrastructure({
        infrastructure,
        dependencies: setup.dependencies,
        repositories: setup.repositories,
        config: setup.config,
      });
      automation.#settlement = AutomationModule.#composeSettlement(
        setup,
        infrastructure,
        automation,
      );
      automation.#triggerSentRetention = setup.repositories.triggerSentRetention;
      automation.#tenantRetention = {
        resolve: (tenantId) =>
          setup.dependencies.retention.getResolvedForProject({ projectId: tenantId }),
      };
      automation.#reportDispatcher = ReportDispatcherService.create({
        repositories: setup.repositories,
        projects: setup.dependencies.projects,
        analytics: setup.dependencies.analytics,
        traces: setup.dependencies.traces,
        authz: setup.dependencies.authorization,
        delivery: infrastructure.delivery,
        holds: infrastructure.holds,
        slackDestinations: infrastructure.slackDestinations,
        suppression: automation.#automation,
        baseHost: publicBaseUrl ?? "",
      });
      automation.#migration = SlackConnectionMigration.create({
        pass: SlackConnectionMigrationService.create({
          triggers,
          projects,
          slack,
          slackConnections,
        }),
      });
      automation.#slackClaims = AutomationSlackClaimReconcileService.create({
        slack,
        triggers,
        slackConnections,
      });
      automation.#triggerJsonText = TriggerJsonTextUnwrapService.create({ triggers });
      automation.#triggerQueryMigration = TriggerQueryMigrationService.create({
        traces: setup.dependencies.traces,
        analytics: setup.dependencies.analytics,
        triggers,
        clock: { now: () => nowInstant() },
      });
      return automation;
    });
  }

  /** The graph-alert delivery a re-evaluation dispatches through (mail, Slack, webhook). */
  static #composeInfrastructure(
    input: AutomationInfrastructureInput,
  ): AutomationComposedInfrastructure {
    const { publicBaseUrl } = input;
    const providers = AutomationProviderRegistryService.create(input.repositories.triggers, {
      allowInsecureLocalUrls: input.allowInsecureLocalUrls,
    });
    const clock: AutomationClock = { now: () => nowInstant() };
    // No public origin, no delivery: a digest would link back to nowhere.
    const delivery: AutomationNotificationDelivery = publicBaseUrl
      ? AutomationNotificationDeliveryService.create({
          mailer: input.notifications,
          renderer: ReactEmailMailRenderer.create(),
          baseHost: publicBaseUrl,
          ...(input.unsubscribeSigningSecret === undefined
            ? {}
            : { unsubscribeSigningSecret: input.unsubscribeSigningSecret }),
          webhookTransport: input.webhooks,
          ...(input.channels
            ? {
                slackWebhookClient: input.channels.slackWebhookClient,
                slackApiTransport: input.channels.slackApiTransport,
              }
            : {}),
          logger,
        })
      : AutomationNotificationDeliveryUnavailableService.create();
    const emailCaps = AutomationEmailCapService.create({
      store: input.repositories.emailCaps,
      fallback: MemoryAutomationEmailCapRepository.create(),
    });
    const holds = AutomationOwnerHoldService.create({
      authorization: input.authorization,
      projects: input.projects,
      auditLog: input.auditLog,
      triggers: input.repositories.triggers,
      clock,
    });

    return {
      holds,
      delivery,
      emailCaps,
      verifier: input.verifier,
      clock,
      notifier: AutomationGraphAlertNotifierService.create({
        publicBaseUrl,
        repositories: input.repositories,
        caps: input.caps,
        providers,
        clock,
        delivery,
        emailCaps,
        holds,
      }),
      logger,
      slackDestinations: input.slackDestinations,
      slackConnections: input.slackConnections,
      dispatchErrors: AutomationDispatchErrorsService.create(),
      runaway: AutomationRunawayUncontainedService.create(logger),
      testFire: AutomationTestFireService.create({
        mail: input.notifications,
        delivery,
        webhooks: input.webhooks,
      }),
      persistCaps: input.repositories.persistCaps,
      providers,
      // Main listed channels over conversations.list; only a process with no transport cannot.
      slackChannels: input.channels
        ? SlackWebApiDeliveryChannel.create(input.channels.slackApiTransport)
        : AutomationSlackDirectoryUnavailableService.create(),
      traceFilters: AutomationTraceFilterCompilerService.create({ traces: input.traces, logger }),
      limits: input.repositories.callCounter,
      audit: AutomationAuditSinkService.create(input.auditLog),
      publicBaseUrl,
    };
  }

  /**
   * Main's worker-automation-settlement.composition.ts, over peers instead of foreign tables.
   * Containment shares the ledger's suppression rows, so the breach resolves it late.
   */
  static #composeSettlement(
    setup: AutomationSetup,
    infrastructure: AutomationComposedInfrastructure,
    automation: AutomationModule,
  ): AutomationSettlement {
    const { dependencies, config, repositories } = setup;
    const { clock } = infrastructure;
    const baseHost = infrastructure.publicBaseUrl ?? "";
    // Only the ceiling's tier is resolved here; the COUNTING stays on the ledger's shared slot.
    const persistCaps = AutomationPersistCapService.create({
      projects: dependencies.projects,
      planProvider: dependencies.entitlement,
      slots: infrastructure.persistCaps,
      config: {
        free: config.persistDailyCapFree,
        paid: config.persistDailyCapPaid,
        enterprise: config.persistDailyCapEnterprise,
      },
    });
    let containment: RunawayContainmentService | undefined;
    const ledger = AutomationSettlementLedgerService.create({
      triggers: repositories.triggers,
      suppressions: repositories.suppressions,
      clock,
      persistCaps: infrastructure.persistCaps,
      persistCap: {
        kind: "resolved",
        resolve: (projectId) => persistCaps.resolvePersistDailyCap(projectId),
      },
      breach: AutomationSettlementBreachLateService.create({
        reported: AutomationSettlementBreachLoggedService.create(logger),
        resolve: () => containment,
      }),
    });
    const runaway = AutomationRunawayService.create({
      claims: repositories.containmentClaims,
      directories: {
        projects: dependencies.projects,
        authorization: dependencies.authorization,
        users: dependencies.users,
      },
      suppression: ledger,
      mailer: { send: (content) => dependencies.notifications.sendEmail(content) },
      traces: dependencies.traces,
      metrics: AutomationRunawayMetricsOtelService.create(),
      nextStep: AutomationNextStepService.create({
        projects: dependencies.projects,
        plans: dependencies.entitlement,
        nextStep: dependencies.entitlement,
        baseHost,
        logger,
      }),
      baseHost,
      logger,
    });
    const refusals = AutomationQueryRefusalService.create({
      queryRefusals: repositories.queryRefusals,
      notices: runaway,
      triggers: repositories.triggers,
      slackClaims: AutomationSlackClaimService.create({
        slackConnections: infrastructure.slackConnections,
        triggers: repositories.triggers,
      }),
      clock,
    });
    automation.#queryRefusals.bind(refusals);
    containment = RunawayContainmentService.create({
      runaway,
      triggers: repositories.triggers,
      clock,
      slackConnections: infrastructure.slackConnections,
    });

    const { batchAlerts, ...valueAlerts } = AutomationModule.#composeValueAlerts(
      setup,
      infrastructure,
    );
    return {
      settlement: AutomationSettlementDispatchService.create({
        automation: ledger,
        notifyCaps: repositories.notifyCaps,
        monitorGate: TriggerMonitorGateService.create({
          monitors: dependencies.monitors,
          now: () => clock.now(),
        }),
        holds: infrastructure.holds,
        projects: dependencies.projects,
        traces: dependencies.traces,
        baseHost,
        confirmation: AutomationSettlementMatchConfirmationService.create({
          evaluations: dependencies.evaluations,
          traces: dependencies.traces,
          traceFilters: dependencies.traces,
          evaluationFilters: dependencies.evaluations,
          spans: dependencies.traces,
          queryFlag: TriggerQueryFlagService.create({
            flags: dependencies.flags,
            projects: dependencies.projects,
          }),
        }),
        persistActions: AutomationPersistActionService.create({
          automation: ledger,
          projects: dependencies.projects,
          traces: dependencies.traces,
          mapper: DatasetTraceMapperService.create(),
          writer: PersistActionWriterService.create({
            datasets: dependencies.datasets,
            annotations: dependencies.annotations,
            labels: dependencies.traces,
          }),
          queryRows: TriggerQueryRowsService.create({
            analytics: dependencies.analytics,
            evaluations: dependencies.evaluations,
            traces: dependencies.traces,
            refusals,
          }),
          evaluations: dependencies.evaluations,
        }),
        delivery: infrastructure.delivery,
        emailCaps: infrastructure.emailCaps,
        slackDestinations: infrastructure.slackDestinations,
        webhooks: AutomationWebhookSecretsService.create(repositories.triggers),
        clock,
        observability: AutomationSettlementObservabilityService.create({
          capture: (error, extra) =>
            logger.error({ ...extra, error }, "Automation settlement dispatch failed"),
        }),
        emailHourlyCap: config.emailHourlyCap,
        tenantDailyCap: config.tenantDailyCap,
      }),
      scheduledIntents: AutomationScheduledIntentsService.create({
        heartbeat: GraphTriggerHeartbeatService.create({
          triggers: repositories.triggers,
          triggerSent: repositories.graphTriggerSent,
          analytics: dependencies.analytics,
          logger,
        }),
        graphActivity: automation.#automation,
        valueAlerts,
      }),
      batchAlerts,
    };
  }

  /**
   * The alerts on a query's value the graph alert sweep checks, and the alerts on a batch-level
   * evaluation's settled windows, which share their delivery and incidents (ADR-263).
   */
  static #composeValueAlerts(
    setup: AutomationSetup,
    infrastructure: AutomationComposedInfrastructure,
  ): {
    sweep: ValueAlertSweepService;
    evaluator: ValueAlertEvaluatorService;
    batchAlerts: BatchAlertService;
  } {
    const { dependencies, repositories } = setup;
    const latestEvaluations = TriggerLatestEvaluationService.create({
      repository: repositories.latestEvaluations,
      logger,
    });
    const flag = TriggerQueryFlagService.create({
      flags: dependencies.flags,
      projects: dependencies.projects,
    });
    const monitorGate = TriggerMonitorGateService.create({
      monitors: dependencies.monitors,
      now: () => infrastructure.clock.now(),
    });
    const delivery = {
      incidents: repositories.valueAlertIncidents,
      projects: dependencies.projects,
      notifier: infrastructure.notifier,
      slackDestinations: infrastructure.slackDestinations,
      dispatchErrors: infrastructure.dispatchErrors,
      logger,
      baseHost: infrastructure.publicBaseUrl ?? "",
    };
    return {
      sweep: ValueAlertSweepService.create({
        incidents: repositories.valueAlertIncidents,
        triggers: repositories.triggers,
        latestEvaluations,
        flag,
        logger,
      }),
      evaluator: ValueAlertEvaluatorService.create({
        ...delivery,
        triggers: repositories.triggers,
        monitorGate,
        analytics: dependencies.analytics,
        traces: dependencies.traces,
        latestEvaluations,
        clock: infrastructure.clock,
      }),
      batchAlerts: BatchAlertService.create({
        flag,
        triggers: repositories.triggers,
        monitorGate,
        incidents: repositories.valueAlertIncidents,
        delivery: ValueAlertDeliveryService.create(delivery),
        latestEvaluations,
        clock: infrastructure.clock,
        logger,
      }),
    };
  }

  /**
   * Composes over an already-built {@link AutomationInfrastructure}. Kept
   * because a hand composition (and every unit test's fixture) still builds
   * one directly rather than from a process setup.
   */
  static fromInfrastructure(setup: {
    infrastructure: AutomationInfrastructure;
    dependencies: AutomationRuntimeDependencies;
    repositories: AutomationRepositories;
    config: AutomationServerConfig;
  }): AutomationModule {
    const { infrastructure, dependencies, repositories, config } = setup;

    const persistCaps = AutomationPersistCapService.create({
      projects: dependencies.projects,
      planProvider: dependencies.entitlement,
      config: {
        free: config.persistDailyCapFree,
        paid: config.persistDailyCapPaid,
        enterprise: config.persistDailyCapEnterprise,
      },
      slots: infrastructure.persistCaps,
    });
    const latestEvaluations = TriggerLatestEvaluationService.create({
      repository: repositories.latestEvaluations,
      logger: infrastructure.logger,
    });
    const graph = AutomationGraphService.create({
      triggers: repositories.triggers,
      customGraphs: repositories.customGraphs,
      projects: dependencies.projects,
      analytics: dependencies.analytics,
      notifier: infrastructure.notifier,
      triggerSent: repositories.graphTriggerSent,
      logger: infrastructure.logger,
      slackDestinations: infrastructure.slackDestinations,
      slackConnections: infrastructure.slackConnections,
      dispatchErrors: infrastructure.dispatchErrors,
      latestEvaluations,
      queryFlag: TriggerQueryFlagService.create({
        flags: dependencies.flags,
        projects: dependencies.projects,
      }),
      runaway: infrastructure.runaway,
      clock: infrastructure.clock,
      baseHost: infrastructure.publicBaseUrl ?? "",
    });
    const reportSchedules = ReportScheduleService.create({
      clock: infrastructure.clock,
      triggers: repositories.triggers,
      instances: repositories.processStore,
      holds: infrastructure.holds,
    });
    const automation = AutomationService.create({
      triggers: repositories.triggers,
      history: repositories.history,
      suppressions: repositories.suppressions,
      names: repositories.names,
      customGraphs: repositories.customGraphs,
      webhookDeliveries: dependencies.webhooks,
      verifier: infrastructure.verifier,
      reportSchedules,
      clock: infrastructure.clock,
      graph,
      templates: AutomationTemplateService.create({
        baseHost: infrastructure.publicBaseUrl ?? "",
        delivery: infrastructure.testFire,
      }),
      persistCaps,
      slackConnections: infrastructure.slackConnections,
      holds: infrastructure.holds,
    });
    const rules = AutomationRulesService.create({
      automation,
      projects: dependencies.projects,
    });

    const triggerMatches = AutomationTriggerMatchDispatcherService.create();
    const triggerQueryFlag = TriggerQueryFlagService.create({
      flags: dependencies.flags,
      projects: dependencies.projects,
    });
    const filterValidation = TriggerFilterValidationService.create({
      evaluators: dependencies.evaluators,
      monitors: dependencies.monitors,
    });
    const triggerCatalogue = AutomationTraceTriggerCatalogueService.create({
      triggers: repositories.triggers,
      clock: infrastructure.clock,
    });
    const monitorGate = TriggerMonitorGateService.create({
      monitors: dependencies.monitors,
      now: () => infrastructure.clock.now(),
    });
    const triggerQueries = TriggerQueryService.create({
      analytics: dependencies.analytics,
      monitors: dependencies.monitors,
      triggers: repositories.triggers,
      flag: triggerQueryFlag,
    });
    const authoringCollaborators = {
      automation,
      rules,
      monitors: dependencies.monitors,
      monitorGate,
      providers: infrastructure.providers,
      slackChannels: infrastructure.slackChannels,
      slackDestinations: infrastructure.slackDestinations,
      slackConnections: infrastructure.slackConnections,
      traceFilters: infrastructure.traceFilters,
      limits: infrastructure.limits,
      filterValidation,
      logger: infrastructure.logger,
      holds: infrastructure.holds,
      queries: triggerQueries,
    };
    const authoring = AutomationAuthoringService.create(authoringCollaborators);
    const followUpActions = AutomationFollowUpActionsService.create({
      triggers: repositories.triggers,
      upserts: AutomationUpsertService.create(authoringCollaborators),
      authoring,
      automation,
      queries: triggerQueries,
      logger: infrastructure.logger,
    });
    const queryRefusals = AutomationQueryRefusalLateService.create();
    const microbatch = AutomationMicrobatchClockService.create({
      runner: AutomationMicrobatchRunService.create({
        queue: repositories.microbatchQueue,
        triggers: triggerCatalogue,
        monitorGate,
        queryFlag: triggerQueryFlag,
        analytics: dependencies.analytics,
        traces: dependencies.traces,
        triggerMatches,
        refusals: queryRefusals,
      }),
    });

    return new AutomationModule({
      automation,
      rules,
      authoring,
      followUpActions,
      triggerQueries,
      queryRefusals,
      triggerMatchPreviews: TriggerMatchPreviewService.create({
        queries: triggerQueries,
        analytics: dependencies.analytics,
        traces: dependencies.traces,
        now: () => infrastructure.clock.now().epochMilliseconds,
      }),
      publicApi: AutomationPublicApiService.create({
        automation,
        monitorGate,
        rules,
        providers: infrastructure.providers,
        slackConnections: infrastructure.slackConnections,
        slackDestinations: infrastructure.slackDestinations,
        filterValidation,
        queries: triggerQueries,
        queryMigration: TriggerQueryMigrationService.create({
          traces: dependencies.traces,
          analytics: dependencies.analytics,
          triggers: repositories.triggers,
          clock: infrastructure.clock,
        }),
        queryFlag: triggerQueryFlag,
        history: repositories.history,
        traceFilters: infrastructure.traceFilters,
        limits: infrastructure.limits,
        logger: infrastructure.logger,
      }),
      latestEvaluations,
      monitors: dependencies.monitors,
      audit: infrastructure.audit,
      auditLog: dependencies.auditLog,
      limits: infrastructure.limits,
      publicBaseUrl: infrastructure.publicBaseUrl,
      evaluations: AutomationEvaluationSubscriberService.create({
        triggers: triggerCatalogue,
        graphActivity: automation,
        traces: dependencies.traces,
        evaluationFilters: AutomationEvaluationTriggerFilterService.create(dependencies.traces),
        triggerMatches,
        matchRecordMetrics: AutomationMatchRecordMetricsService.create(),
        runs: dependencies.evaluations,
        queryFlag: triggerQueryFlag,
        microbatchQueue: AutomationMicrobatchQueueService.create({
          queue: repositories.microbatchQueue,
        }),
        monitorGate,
        labels: TriggerLabelRemovalService.create({ labels: dependencies.traces }),
      }),
      triggerMatches,
      microbatch,
      reportSchedules,
      settlement: undefined,
      traceErasure: AutomationTraceErasureService.create({ sends: repositories.triggers }),
      opsReads: AutomationOpsReadsService.create({
        census: repositories.triggerSentCensus,
        processStore: repositories.processStore,
        evaluationFilters: AutomationEvaluationTriggerFilterService.create(dependencies.traces),
        now: () => infrastructure.clock.now(),
      }),
      followUpPrivacy: FollowUpVariablePrivacyService.create(dependencies.traces),
      followUps: TriggerFollowUpLifecycleService.create({
        triggers: repositories.triggers,
        automation,
        copies: followUpActions,
      }),
    });
  }

  #automation: AutomationService;
  #migration: SlackConnectionMigration | undefined;
  #rules: AutomationRulesService;
  #authoring: AutomationAuthoringService;
  #publicApi: AutomationPublicApiService;
  readonly #latestEvaluations: TriggerLatestEvaluationService;
  #monitors: MonitorApiContract;
  #audit: AutomationAuditSink;
  readonly #auditLog: AuditLogApi;
  #limits: AutomationCallCounter;
  readonly #publicBaseUrl: string | undefined;
  readonly #evaluations: AutomationEvaluationSubscriberService;
  readonly #triggerMatches: AutomationTriggerMatchDispatcherService;
  readonly #microbatch: AutomationMicrobatchClockService;
  readonly #queryRefusals: AutomationQueryRefusalLateService;
  readonly #reportSchedules: ReportScheduleService;
  #slackClaims: AutomationSlackClaimReconcileService | undefined;
  #triggerJsonText: TriggerJsonTextUnwrapService | undefined;
  #triggerQueryMigration: TriggerQueryMigrationService | undefined;
  #settlement: AutomationSettlement | undefined;
  #reportDispatcher: ReportDispatcher | undefined;
  #tenantRetention: RetentionPolicyResolver | undefined;
  #triggerSentRetention: TriggerSentRetentionRepository | undefined;
  #reportInstances: Pick<ProcessStore, "findByRef"> | undefined;
  readonly #traceErasure: AutomationTraceErasureService;
  readonly #opsReads: AutomationOpsReadsService;
  readonly #followUpActions: AutomationFollowUpActionsService;
  readonly #triggerQueries: TriggerQueryService;
  readonly #triggerMatchPreviews: TriggerMatchPreviewService;
  readonly #followUps: TriggerFollowUpLifecycleService;
  readonly #followUpPrivacy: FollowUpVariablePrivacyService;

  private constructor(collaborators: AutomationAppCollaborators) {
    this.#automation = collaborators.automation;
    this.#rules = collaborators.rules;
    this.#authoring = collaborators.authoring;
    this.#publicApi = collaborators.publicApi;
    this.#latestEvaluations = collaborators.latestEvaluations;
    this.#monitors = collaborators.monitors;
    this.#audit = collaborators.audit;
    this.#auditLog = collaborators.auditLog;
    this.#limits = collaborators.limits;
    this.#publicBaseUrl = collaborators.publicBaseUrl;
    this.#evaluations = collaborators.evaluations;
    this.#triggerMatches = collaborators.triggerMatches;
    this.#microbatch = collaborators.microbatch;
    this.#queryRefusals = collaborators.queryRefusals;
    this.#reportSchedules = collaborators.reportSchedules;
    this.#settlement = collaborators.settlement;
    this.#traceErasure = collaborators.traceErasure;
    this.#opsReads = collaborators.opsReads;
    this.#followUpActions = collaborators.followUpActions;
    this.#triggerQueries = collaborators.triggerQueries;
    this.#triggerMatchPreviews = collaborators.triggerMatchPreviews;
    this.#followUps = collaborators.followUps;
    this.#followUpPrivacy = collaborators.followUpPrivacy;
  }

  /** automation_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline(): AutomationTraceErasurePipeline {
    return this.#traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<AutomationTraceErasurePipeline>): void {
    this.#traceErasure.connect(commands);
  }

  /** The `automations` pipeline, over the settlement {@link create} composed. */
  eventingPipeline({ processStore }: { processStore: ProcessStore }): AutomationsPipeline {
    if (!this.#settlement || !this.#reportDispatcher) {
      throw new Error("Automation was asked for its pipeline, but no settlement was composed");
    }
    if (!this.#triggerSentRetention) {
      throw new Error(
        "Automation was asked for its pipeline, but no triggerSentRetention repository was composed",
      );
    }
    this.#reportInstances = processStore;
    // A built pipeline means an outbox: audit writes ride it from here on (Alex, Q72).
    this.#audit = OutboxAutomationAuditSink.create(processStore);
    return createAutomationsPipeline({
      ...this.#settlement,
      auditLog: this.#auditLog,
      retention: processStore,
      triggerSentRetention: this.#triggerSentRetention,
      reports: this.#reportDispatcher,
      reportRuns: this.#reportSchedules,
      peerReactions: this.#evaluations,
      followUps: this.#followUps,
      tenantRetention: this.#tenantRetention,
    });
  }

  /** The pipeline `automation_microbatch` registers: the one-minute clock and its runs. */
  microbatchPipeline(input: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): AutomationMicrobatchPipeline {
    return this.#microbatch.pipeline(input);
  }

  /** Binds the micro-batch pipeline's own sender. */
  connectMicrobatchCommands(commands: EventingCommands<AutomationMicrobatchPipeline>): void {
    this.#microbatch.connect(commands);
  }

  /** Binds the registered `automations` pipeline's own senders. */
  connectCommands(commands: EventingCommands<AutomationsPipeline>): void {
    this.#triggerMatches.connect(commands);
    this.#reportSchedules.connect({
      commands,
      ...(this.#reportInstances ? { instances: this.#reportInstances } : {}),
    });
  }

  /** Configures every active report that has no schedule process yet (the tasks backfill). */
  reconcileReportSchedules(): Promise<{ repaired: number }> {
    return this.#reportSchedules.reconcile();
  }

  /** Claims every active Slack automation's connection, then releases what none holds. */
  reconcileSlackClaims(input: SlackClaimReconcileInput): Promise<SlackClaimReconcileCounts> {
    if (!this.#slackClaims) {
      throw new Error(
        "This AutomationModule was composed from already-built services, so it holds no Slack " +
          "claim reconcile: compose it through AutomationModule.create to run that step.",
      );
    }
    return this.#slackClaims.reconcile(input);
  }

  /** Rewrites trigger filters and action params an earlier release stored as JSON text. */
  unwrapTriggerJsonText(input: TriggerJsonTextUnwrapInput): Promise<TriggerJsonTextCounts> {
    if (!this.#triggerJsonText) {
      throw new Error(
        "This AutomationModule was composed from already-built services, so it holds no trigger " +
          "JSON-text unwrap: compose it through AutomationModule.create to run that step.",
      );
    }
    return this.#triggerJsonText.unwrap(input);
  }

  /** Moves old trigger conditions onto statements where they prove equal (ADR-258). */
  migrateTriggersToQueries(input: {
    from?: TriggerQueryMigrationCheckpoint;
    dryRun: boolean;
    signal?: AbortSignal;
    onPage?: (checkpoint: TriggerQueryMigrationCheckpoint) => Promise<void>;
  }): Promise<TriggerQueryMigrationCounts> {
    if (!this.#triggerQueryMigration) {
      throw new Error(
        "This AutomationModule was composed from already-built services, so it holds no trigger " +
          "query migration: compose it through AutomationModule.create to run that step.",
      );
    }
    return this.#triggerQueryMigration.migrate(input);
  }

  // -- reads -----------------------------------------------------------------

  /** Every automation in the project, deleted rows excluded by the service. */
  getAllForProject(input: { projectId: string }): Promise<Trigger[]> {
    return this.#automation.getAllForProject(input);
  }

  /** Every automation the list renders, redacted and enriched. */
  listAutomations(input: { projectId: string }): Promise<AutomationListRow[]> {
    return this.#authoring.listRows(input);
  }

  findPausedWithEvaluation(input: {
    projectId: string;
    triggers: readonly { id: string; monitorId?: string | null }[];
  }): Promise<string[]> {
    return this.#authoring.findPausedWithEvaluation(input);
  }

  /** One automation, or null when the project does not have it. */
  findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null> {
    return this.#automation.findById(input);
  }

  /** One automation with every secret stripped, for a browser to read. */
  findRedactedById(input: { triggerId: string; projectId: string }): Promise<Trigger | null> {
    return this.#authoring.findRedactedById(input);
  }

  /** One LIVE automation, or null when the project does not have one. */
  findLiveById(input: { triggerId: string; projectId: string }): Promise<Trigger | null> {
    return this.#rules.findLiveById(input);
  }

  /** One live automation, refusing when the project does not have it. */
  getById(input: { triggerId: string; projectId: string }): Promise<Trigger> {
    return this.#rules.getById(input);
  }

  /** One automation by the custom graph it watches, or null. */
  findByCustomGraphId(input: {
    projectId: string;
    customGraphId: string;
  }): Promise<Trigger | null> {
    return this.#automation.findByCustomGraphId(input);
  }

  getByCustomGraphIds(input: { projectId: string; customGraphIds: string[] }): Promise<Trigger[]> {
    return this.#automation.getByCustomGraphIds(input);
  }

  /** Refuses a graph alert whose graph is not this project's. */
  assertCustomGraphInProject(input: { customGraphId: string; projectId: string }): Promise<void> {
    return this.#rules.assertCustomGraphInProject(input);
  }

  /** Whether a graph alert's graph exists in this project. */
  customGraphExistsInProject(input: {
    customGraphId: string;
    projectId: string;
  }): Promise<boolean> {
    return this.#automation.customGraphExistsInProject(input);
  }

  /** The names of the custom graphs a list of automations points at. */
  getCustomGraphNamesByIds(input: {
    customGraphIds: string[];
    projectId: string;
  }): Promise<CustomGraphNameRef[]> {
    return this.#automation.getCustomGraphNamesByIds(input);
  }

  /** The monitors an automation's conditions name. */
  getMonitorsByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]> {
    return this.#monitors.getAllByIds(input);
  }

  /** How many automations go with an online evaluation when it is deleted. */
  countFollowUpActions(input: { projectId: string; monitorId: string }): Promise<number> {
    return this.#followUps.count(input);
  }

  /** The plan's daily ceiling on persist actions. */
  resolvePersistDailyCap(projectId: string): Promise<number> {
    return this.#automation.resolvePersistDailyCap(projectId);
  }

  /** Today's confirmed-match and skipped counts, per automation. */
  readPersistCapCounts(input: {
    projectId: string;
    triggerIds: readonly string[];
    now: Instant;
    cap: number;
  }): Promise<Record<string, AutomationPersistCapCount>> {
    return this.#automation.readPersistCapCounts(input);
  }

  /** The ceiling and what each automation has spent of it today. */
  readDailyCapStatus(input: {
    projectId: string;
  }): Promise<{ cap: number; counts: Record<string, AutomationPersistCapCount> }> {
    return this.#authoring.readDailyCapStatus(input);
  }

  /** How often each automation has fired. */
  getFireStats(input: { projectId: string }): Promise<TriggerFireStats[]> {
    return this.#automation.getFireStats(input);
  }

  /** The activity feed, for one automation or for the whole project. */
  getRecentFires(input: {
    projectId: string;
    triggerId?: string;
    limit: number;
  }): Promise<TriggerFire[]> {
    return this.#automation.getRecentFires(input);
  }

  /** The per-attempt webhook delivery log for one automation (ADR-040 §6). */
  getRecentWebhookDeliveries(input: {
    projectId: string;
    triggerId: string;
    limit: number;
  }): Promise<WebhookDeliveryRow[]> {
    return this.#automation.getRecentWebhookDeliveries(input);
  }

  /** When each report next runs and last ran, as the scheduler knows it. */
  getReportSchedules(input: { projectId: string }): Promise<ReportSchedule[]> {
    return this.#automation.getReportSchedules(input);
  }

  /** The Slack connection move, which the module declares as its tenant step. */
  slackConnectionMigration(): SlackConnectionMigration {
    if (!this.#migration) {
      throw new Error(
        "This AutomationModule was composed from already-built services, so it holds no migration: " +
          "compose it through AutomationModule.create to declare its tenant step.",
      );
    }
    return this.#migration;
  }

  /** The Slack conversations a bot token can see, for the channel picker. */
  listSlackChannels(input: AutomationApiListSlackChannelsInput): Promise<SlackChannelListing> {
    return this.#authoring.listSlackChannels(input);
  }

  // -- writes ----------------------------------------------------------------

  /**
   * Stores a new automation. The service invalidates the project's dispatch
   * cache as part of the write, so nothing here has to remember to.
   */
  create(command: CreateTriggerCommand): Promise<Trigger> {
    return this.#automation.create(command);
  }

  /**
   * Stores a new TRACE automation, which must name a condition -- one with
   * none matches every trace forever. Graph alerts and reports are exempt
   * (a threshold and a schedule are their conditions) and use {@link create}.
   */
  async createTraceAutomation(command: CreateTriggerCommand): Promise<Trigger> {
    this.assertTraceConditionPresent(command.filters);

    return this.create(command);
  }

  /** The authoring surface's legacy create, with its per-action refusals. */
  createAutomation(input: AutomationApiCreateInput, author: AutomationAuthor): Promise<Trigger> {
    return this.#authoring.create({ input, author });
  }

  /** The authoring drawer's save: one row, whichever of the three kinds it is. */
  saveAutomation(input: AutomationApiUpsertInput, author: AutomationAuthor): Promise<Trigger> {
    return this.#authoring.save({ input, author });
  }

  /** Parse only: the plan a save of this query would store, or why it would be refused. */
  describeTriggerQuery(
    input: AutomationApiDescribeQueryInput,
    author: AutomationAuthor,
  ): Promise<TriggerQueryDescription> {
    return this.#triggerQueries.describe({ ...input, saver: { userId: author.id } });
  }

  /** Runs the query as the member over the last 7 days: at most 5 trace ids, never their text. */
  previewTriggerQueryMatches(
    input: AutomationApiPreviewQueryMatchesInput,
    member: AutomationAuthor,
  ): Promise<TriggerMatchPreview> {
    return this.#triggerMatchPreviews.preview({ ...input, userId: member.id });
  }

  /** Whether a privacy rule leaves the evaluation's variables out of a follow-up's rows. */
  getFollowUpPrivacy(input: { projectId: string }): Promise<AutomationFollowUpPrivacy> {
    return this.#followUpPrivacy.get(input);
  }

  /** An online evaluation's live follow-up actions, redacted, oldest first. */
  findFollowUpActions(input: { projectId: string; monitorId: string }): Promise<Trigger[]> {
    return this.#followUpActions.findFollowUpActions(input);
  }

  /** Replaces an evaluation's follow-up actions; one refused action writes nothing. */
  saveFollowUpActions(
    input: AutomationApiSaveFollowUpActionsInput,
    author: AutomationAuthor,
  ): Promise<Trigger[]> {
    return this.#followUpActions.saveFollowUpActions(input, author);
  }

  /** A replicated evaluation's copy of its source's follow-up actions. */
  copyFollowUpActions(
    input: AutomationApiCopyFollowUpActionsInput,
  ): Promise<{ copied: number; skipped: number }> {
    return this.#followUpActions.copyFollowUpActions(input);
  }

  /** Pausing and resuming, including the report's calendar entry. */
  async setAutomationActive(
    input: AutomationApiToggleTriggerInput,
    author: AutomationAuthor,
  ): Promise<Trigger> {
    const { projectId, triggerId, active } = input;
    const saver = { userId: author.id };
    const check: TriggerSwitchOnCheck = active
      ? await this.#triggerQueries.assertMaySwitchOn({ projectId, triggerId, saver })
      : {};
    return this.#authoring.setActive(input, check.checked);
  }
  deactivateProjectTriggers(
    input: AutomationApiDeactivateProjectTriggersInput,
  ): Promise<{ deactivated: number }> {
    return this.#authoring.deactivateProjects(
      automationApiDeactivateProjectTriggersInputSchema.parse(input),
    );
  }

  /** Replaces one automation's condition, keeping it from matching everything. */
  replaceAutomationFilters(
    input: AutomationApiUpdateTriggerFiltersInput,
    author: AutomationAuthor,
  ): Promise<Trigger> {
    return this.#authoring.replaceFilters({ input, author });
  }

  /** Updates an automation; delivery settings go through the save's persist hook. */
  update(command: UpdateTriggerCommand): Promise<Trigger> {
    return this.#authoring.update(command);
  }

  /**
   * Removes an automation: the soft delete AND the retirement of any
   * scheduled-report entry, always both. A calendar entry left behind keeps
   * waking the scheduler forever. Idempotent for one that was never a report.
   */
  getPublicTrigger(input: { projectId: string; triggerId: string }): Promise<PublicTrigger> {
    return this.#publicApi.getRedactedById(input);
  }

  deletePublicTrigger(input: { projectId: string; triggerId: string }): Promise<void> {
    return this.#publicApi.deleteById(input);
  }

  createPublicTrigger(input: {
    projectId: string;
    actorId: string;
    saver: LangWatchQLStatementSaver;
    input: AutomationRestCreateInput;
  }): Promise<PublicTrigger> {
    return this.#publicApi.create(input);
  }

  updatePublicTrigger(input: {
    projectId: string;
    triggerId: string;
    actorId: string;
    saver: LangWatchQLStatementSaver;
    input: AutomationRestUpdateInput;
  }): Promise<PublicTrigger> {
    return this.#publicApi.update(input);
  }

  setPublicTriggerActive(input: {
    projectId: string;
    triggerId: string;
    active: boolean;
    saver: LangWatchQLStatementSaver;
  }): Promise<PublicTrigger> {
    return this.#publicApi.setActive(input);
  }

  getFireHistory(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage> {
    return this.#publicApi.getFireHistory(input);
  }

  findLatestEvaluation(input: AutomationApiTriggerScope): Promise<TriggerLatestEvaluation[]> {
    return this.#latestEvaluations.findByTriggerId(input);
  }

  getNextFiring(input: AutomationApiTriggerScope): Promise<NextFiring> {
    return this.#automation.getNextFiring(input);
  }

  listFireHistoryPage(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage> {
    return this.#automation.listFireHistoryPage(input);
  }

  testFireStoredTrigger(input: { projectId: string; triggerId: string }): Promise<TestFireResult> {
    return this.#publicApi.testFire(input);
  }

  async delete(input: { triggerId: string; projectId: string }): Promise<void> {
    await this.#automation.softDeleteById(input);
    await this.#automation.removeReportSchedule({
      projectId: input.projectId,
      triggerId: input.triggerId,
    });
  }

  softDeleteById(input: { triggerId: string; projectId: string }): Promise<Trigger> {
    return this.#automation.softDeleteById(input);
  }

  /** Puts one report on the calendar scheduler (ADR-044). */
  syncReportSchedule(input: {
    projectId: string;
    triggerId: string;
    cron: string;
    timezone: string;
  }): Promise<void> {
    return this.#automation.syncReportSchedule(input);
  }

  /** Retires one report's calendar entry. Idempotent. */
  removeReportSchedule(input: { projectId: string; triggerId: string }): Promise<void> {
    return this.#automation.removeReportSchedule(input);
  }

  /** Every live report's schedule across projects, for the operator scheduler. */
  findAllReportSchedules(): Promise<OperatorReportSchedule[]> {
    return this.#reportSchedules.findAllAcrossProjects();
  }

  /** An operator's pause or resume of one report's schedule. */
  setReportScheduleActive(input: {
    projectId: string;
    triggerId: string;
    active: boolean;
  }): Promise<void> {
    return this.#reportSchedules.setActive(input);
  }

  /** An operator's run-now: one extra send, the cadence unchanged. */
  requestReportRun(input: { projectId: string; triggerId: string }): Promise<void> {
    return this.#reportSchedules.requestRun(input);
  }

  /** An operator's release of a stale run; a run started since is left alone. */
  clearReportRun(input: {
    projectId: string;
    triggerId: string;
    requestId: string;
  }): Promise<void> {
    return this.#reportSchedules.settleRun({ ...input, outcome: "cleared" });
  }

  /** Flushes the project's dispatch cache. */
  invalidate(projectId: string): Promise<void> {
    return this.#automation.invalidate(projectId);
  }

  // -- rules -----------------------------------------------------------------

  /** Refuses a trace automation with no condition. */
  assertTraceConditionPresent(filters: Record<string, unknown> | undefined): void {
    this.#rules.assertTraceConditionPresent(filters);
  }

  /** Refuses an edit that would leave a trace automation matching everything. */
  assertConditionSurvivesEdit(input: {
    existing: Trigger;
    filters: Record<string, unknown> | undefined;
  }): void {
    this.#rules.assertConditionSurvivesEdit(input);
  }

  /** The template draft an author is about to save. Throws on a bad template. */
  validateTemplateDraft(draft: TestFireTemplateDraft): void {
    this.#automation.validateTemplateDraft(draft);
  }

  // -- the project an automation belongs to ----------------------------------

  /** The project's name and slug, as a rendered notification quotes them. */
  getProjectIdentity(projectId: string): Promise<AutomationProjectIdentity> {
    return this.#rules.getProjectIdentity(projectId);
  }

  // -- the test fire ---------------------------------------------------------

  /** Renders and delivers one test notification (ADR-031). */
  testFire(input: TestFireInput): Promise<TestFireResult> {
    return this.#automation.testFire(input);
  }

  /** The authoring drawer's test-fire button, throttled and self-addressed. */
  sendTestFire(
    input: AutomationApiTestFireInput,
    author: AutomationTestFireAuthor,
  ): Promise<TestFireResult> {
    return this.#authoring.testFire({ input, author });
  }

  /** The email an authoring draft would send, rendered without delivery. */
  previewTriggerEmail(
    input: AutomationApiPreviewMatchedEmailInput,
  ): Promise<AutomationEmailPreview> {
    return this.#authoring.previewEmail(input);
  }

  // -- email suppression (ADR-031) -------------------------------------------

  /** The masked recipient and names behind an unsubscribe token, or null. */
  findUnsubscribeView(input: { token: string }): Promise<{
    projectName: string;
    triggerName: string | null;
    email: string;
  } | null> {
    return this.#automation.findUnsubscribeView(input);
  }

  /**
   * The unsubscribe page's own read, throttled per caller -- public, so it
   * is a target for brute-forcing tokens; an unknown caller falls back to a
   * shared bucket, since a missing address must still throttle, not bypass.
   */
  async resolveUnsubscribeView(input: {
    token: string;
    callerAddress: string | null;
  }): Promise<UnsubscribeView> {
    await this.#countUnsubscribe({
      action: "resolve",
      callerAddress: input.callerAddress,
      max: UNSUBSCRIBE_RESOLVE_MAX,
    });

    const view = await this.#automation.findUnsubscribeView({ token: input.token });

    if (!view) {
      throw new UnsubscribeLinkInvalidError(
        "This unsubscribe link is invalid or has expired.",
        404,
      );
    }

    return view;
  }

  /** Records the unsubscribe. Idempotent - the upsert collapses duplicates. */
  confirmUnsubscribe(input: { token: string; scope: "trigger" | "project" }): Promise<void> {
    return this.#automation.confirmUnsubscribe(input);
  }

  /**
   * The same confirmation from either affordance, throttled per caller. A
   * bad token is the recipient's problem; a persistence failure is ours and
   * is re-raised as-is, degrading to "unknown" plus a trace id.
   */
  async acceptUnsubscribe(input: {
    token: string;
    scope: "trigger" | "project";
    callerAddress: string | null;
    via: UnsubscribeChannel;
  }): Promise<void> {
    if (!input.token) {
      throw new UnsubscribeLinkInvalidError("This unsubscribe link has no token.", 400);
    }

    await this.#countUnsubscribe({
      action: input.via === "one-click" ? "one-click" : "confirm",
      callerAddress: input.callerAddress,
      max: UNSUBSCRIBE_CONFIRM_MAX,
    });

    try {
      await this.#automation.confirmUnsubscribe({ token: input.token, scope: input.scope });
    } catch (err) {
      if (err instanceof InvalidUnsubscribeTokenError) {
        throw new UnsubscribeLinkInvalidError("This unsubscribe link is invalid.", 400);
      }

      throw err;
    }
  }

  /** Every suppression in the project, each row with its automation's name. */
  getAllEnriched(input: {
    projectId: string;
  }): Promise<(EmailSuppression & { triggerName: string | null })[]> {
    return this.#automation.getAllEnriched(input);
  }

  /**
   * The operator-facing suppression list. Audited explicitly, not via the
   * mutation trail, because reading it means reading customer emails.
   */
  async listSuppressions(input: {
    projectId: string;
    actorId: string;
  }): Promise<EmailSuppressionRow[]> {
    const rows = await this.#automation.getAllEnriched({ projectId: input.projectId });

    await this.#audit.record({
      userId: input.actorId,
      projectId: input.projectId,
      action: "emailSuppression.getAll",
      args: {
        recordCount: rows.length,
        triggerIds: [
          ...new Set(rows.map((row) => row.triggerId).filter((id): id is string => id != null)),
        ],
      },
    });

    return rows.map(toSuppressionRow);
  }

  /**
   * One page of the operator-facing list. Every page read is audited on its
   * own, since each page shows customer emails.
   */
  async listSuppressionsPage(
    input: EmailSuppressionPageInput & { actorId: string },
  ): Promise<EmailSuppressionPage> {
    const { rows, nextCursor } = await this.#automation.getPageEnriched({
      projectId: input.projectId,
      limit: input.limit,
      cursor: input.cursor,
    });

    await this.#audit.record({
      userId: input.actorId,
      projectId: input.projectId,
      action: "emailSuppression.getAll",
      args: {
        recordCount: rows.length,
        triggerIds: [
          ...new Set(rows.map((row) => row.triggerId).filter((id): id is string => id != null)),
        ],
        paged: true,
      },
    });

    return { suppressions: rows.map(toSuppressionRow), nextCursor };
  }

  /** Removing a suppression resumes delivery - a deliberate operator action. */
  removeSuppression(input: { id: string; projectId: string }): Promise<void> {
    return this.#automation.removeSuppression(input);
  }

  /** One attempt at the unauthenticated pair, counted before anything is read. */
  async #countUnsubscribe(input: {
    action: "resolve" | "confirm" | "one-click";
    callerAddress: string | null;
    max: number;
  }): Promise<void> {
    const limit = await this.#limits.count({
      key: `unsubscribe:${input.action}:${input.callerAddress ?? "unknown"}`,
      windowSeconds: UNSUBSCRIBE_WINDOW_SECONDS,
      max: input.max,
    });

    if (!limit.allowed) throw new UnsubscribeRateLimitedError();
  }

  // ── the platform's own links ──────────────────────────────────────────────

  /**
   * The platform's own address for one automation resource. A deployment that
   * serves this family but named no public origin refuses by name.
   */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<AutomationUsageCount> {
    return this.#automation.countUsage(input);
  }

  getTriggerSentRetention(): Promise<AutomationTriggerSentRetention> {
    return this.#opsReads.getTriggerSentRetention();
  }

  findEvaluationAlertFires(
    input: AutomationEvaluationAlertFireQuery,
  ): Promise<AutomationEvaluationAlertFire[]> {
    return this.#opsReads.findEvaluationAlertFires(input);
  }

  platformUrl(input: { projectSlug: string; path: string }): string {
    if (this.#publicBaseUrl === undefined) {
      throw new Error(
        "The triggers REST family was asked for a platform link, but this deployment named no public base URL",
      );
    }

    return automationPlatformUrl({ publicBaseUrl: this.#publicBaseUrl, ...input });
  }
}
