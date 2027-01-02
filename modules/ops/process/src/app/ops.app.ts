import { randomBytes } from "node:crypto";

import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { ApiKeyApi, type ApiKeyApi as ApiKeyApiContract } from "@langwatch/api-key-contract";
import type { RestIdentity } from "@langwatch/api/hosting";
import { BearerIdentity } from "@langwatch/api/rest";
/**
 * Operator back office application: holds every capability the feature api reaches, and centralizes
 * rules the transport was deciding separately.
 */
import { AuditLogApi, type RecordAuditLogCommand } from "@langwatch/audit-log-contract";
import { AuthApi, type AuthApi as AuthApiContract } from "@langwatch/auth-contract";
import {
  AuthzApi,
  type AuthzApi as AuthzApiContract,
  PLATFORM_TENANT_ID,
} from "@langwatch/authz-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { CodingAgentApi } from "@langwatch/coding-agent-contract";
import { releaseVersionOf } from "@langwatch/config";
import { DashboardApi } from "@langwatch/dashboard-contract";
import {
  DataRetentionApi,
  type DataRetentionApi as DataRetentionApiContract,
} from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import {
  DEFAULT_LICENSE_PUBLIC_KEY,
  LicensingApi,
  licensingSecrets,
} from "@langwatch/enterprise-licensing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { EvaluationApi } from "@langwatch/evaluation-contract";
import { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  Event,
  RegisteredFoldProjection,
  RegisteredMapProjection,
  RegisteredStateProjection,
  ReplayService as EventingReplayService,
} from "@langwatch/eventing";
import {
  bindProcessFleetMetricsSource,
  unbindProcessFleetMetricsSource,
} from "@langwatch/eventing";
import { ExperimentApi } from "@langwatch/experiment-contract";
import {
  FeatureFlagApi,
  listFeatureFlags,
  type FeatureFlagRules,
  type OperatorFeatureFlagCatalogue,
} from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { GithubApi } from "@langwatch/github-contract";
import { HandledError, NotFoundError, ValidationError } from "@langwatch/handled-error";
import { IdentityApi, type IdentityApi as IdentityApiContract } from "@langwatch/identity-contract";
import { InsightApi } from "@langwatch/insight-contract";
import { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { LangyApi } from "@langwatch/langy-contract";
import { ReactEmailMailRenderer } from "@langwatch/mail";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { grafanaLinkConfigOf } from "@langwatch/observability/grafana-links";
import {
  AdminSessionExpiredError,
  AdminSurfaceHiddenError,
  OpsApi,
  type SeatSharingCheck,
  adminResourceNameSchema,
  type CheckupAnswer,
  CheckupNotSelfHostedError,
  type CheckupResult,
  type ExplicitCheckInput,
  type ProjectCheckupReport,
  OpsCapabilityUnavailableError,
  type UpgradeDiagnosticsAutoSendAnswer,
  type UsageReportAnswer,
  opsBrowserConfig,
  opsConfig,
  opsSecrets,
  type AdminIdentity,
  type AggregateDiscovery,
  type AggregateEventView,
  type AggregateProcessManager,
  type AggregateSearchResult,
  type Anomaly,
  type AnomalyKind,
  type BugReport,
  type BugReportListing,
  type BugReportScreeningSummary,
  type DashboardData,
  type DeadLetterCount,
  type DeadOutboxMessageView,
  type GroupInfo,
  type ListBugReportsInput,
  type OpsApiGetBadgeCountsOutput,
  type OpsEventLogSearchWindow,
  type OpsExplainAnswer,
  type OpsExplainRequest,
  type OpsGrafanaLinkConfig,
  type OpsMigrationCohortResult,
  type OpsMigrationEnrollmentListing,
  type OpsMigrationOrganizationMatch,
  type OpsMigrationOverview,
  type OpsMigrationTargetedRunResult,
  type OpsOperator,
  type OpsPlatformOperator,
  OpsConfirmationRequiredError,
  OpsImpersonatedOperatorRefusedError,
  OpsOperatorRequiredError,
  OpsOperatorSessionRequiredError,
  OpsUnknownFeatureFlagError,
  type OpsOperatorPermission,
  type OpsPipelineRegistrations,
  type OpsScope,
  type OpsSnapshotService,
  type OutboxAttemptView,
  type ProcessAuditEntryView,
  type ProcessFleetSummary,
  type ProcessInstanceDetail,
  type ProcessInstanceRow,
  type ProcessOutboxMessageView,
  type ProcessWakeRow,
  type ProjectionStateAtEvent,
  type ReplayHistoryEntry,
  type ReplayHistoryPage,
  type ReplayHistoryPageInput,
  type ReplayStatus,
  type RunAdminOperationInput,
  type StartAdminImpersonationInput,
  type StopAdminImpersonationInput,
  type OpsServerConfig,
  type ProductAnalyticsTarget,
  type SubmitBugReport,
  type AdminOperationResult,
  type CanaryRedriveQueueDlqInput,
  type CanaryRedriveQueueDlqResult,
  type CanaryUnblockQueueGroupsInput,
  type CanaryUnblockQueueGroupsResult,
  type CancelReplayResult,
  type DeleteBlobInput,
  type DeleteBlobResult,
  type DiscardDeadLettersInput,
  type DiscardDeadLettersResult,
  type DiscardDeadMessageInput,
  type DiscardDeadMessageResult,
  type DiscardQueueDlqGroupsInput,
  type DiscardQueueDlqGroupsResult,
  type DiscoverAggregatesInput,
  type DrainQueueGroupInput,
  type DrainQueueGroupResult,
  type DrainQueueTenantInput,
  type DrainQueueTenantResult,
  type FindHistoryEntryInput,
  type FindInstanceDetailInput,
  type FindQueueGroupInput,
  type GetAggregateEventsInput,
  type GetBlobInput,
  type GetDeadLettersInput,
  type GetDeadLettersResult,
  type GetForAggregateInput,
  type GetInstancesInput,
  type GetInstancesResult,
  type GetOutboxAttemptsInput,
  type GetOutboxInput,
  type GetOutboxResult,
  type GetQueueDrainPreviewInput,
  type GetUpcomingWakesInput,
  type ListBlobsInput,
  type ListParkedQueueGroupsInput,
  type ListParkedQueueTenantsInput,
  type ListPausedQueueKeysInput,
  type ListPausedQueueTenantsInput,
  type ListInsightSchedulesInput,
  type ListPausedSchedulesInput,
  type ListPausedSchedulesResult,
  type ListQueueDlqGroupsInput,
  type ListQueueGroupJobsInput,
  type ListQueueGroupsInput,
  type ListRecentActionsInput,
  type ListScheduledJobsInput,
  type ListSchedulerActionsInput,
  type MoveQueueGroupToDlqInput,
  type MoveQueueGroupToDlqResult,
  type OpsBlobPage,
  type OpsBlobStoreStats,
  type OpsBlobSummary,
  type OpsBlockedSummary,
  type OpsParkedGroupsPage,
  type OpsParkedTenantsPage,
  type OpsQueueDlqGroup,
  type OpsQueueDlqGroupWithQueue,
  type OpsQueueDrainPreview,
  type OpsQueueGroupsPage,
  type OpsQueueJobsPage,
  type OpsQueueReconcileOutcome,
  type OpsInsightSchedule,
  type OpsScheduledJob,
  type PauseQueuePipelineInput,
  type PauseQueueTenantInput,
  type QueueInfo,
  type QueueSummaryInfo,
  type ReadQueuePendingDriftInput,
  type RedriveDeadInstanceInput,
  type RedriveDeadInstanceResult,
  type RedriveDeadLettersInput,
  type RedriveDeadLettersResult,
  type RedriveDeadMessageInput,
  type RedriveDeadMessageResult,
  type RedriveQueueDlqGroupsInput,
  type RedriveQueueDlqGroupsResult,
  type ReleaseLapsedLeaseInput,
  type ReleaseLapsedLeaseResult,
  type ReplayAllQueueGroupsFromDlqInput,
  type ReplayAllQueueGroupsFromDlqResult,
  type ReplayQueueGroupFromDlqInput,
  type ReplayQueueGroupFromDlqResult,
  type RequeueDeadMessagesInput,
  type RequeueDeadMessagesResult,
  type RetryBlockedQueueJobInput,
  type RetryBlockedQueueJobResult,
  type ScanQueuesInput,
  type ScheduleControlInput,
  type SchedulerAuditEntryView,
  type SetScheduleActiveInput,
  type StartImpersonationInput,
  type StartReplayInput,
  type StartReplayResult,
  type StopImpersonationInput,
  type ReconcileQueuePendingInput,
  type OpsQueueReapedStrandedGroups,
  type ReapStrandedQueueGroupsInput,
  type UnblockAllQueueGroupsInput,
  type UnblockAllQueueGroupsResult,
  type UnblockQueueGroupInput,
  type UnblockQueueGroupResult,
  type UnpauseQueuePipelineInput,
  type UnpauseQueueTenantInput,
  type WakeNowInput,
  type WakeNowResult,
  type AdminImpersonationStarted,
  type AdminImpersonationStopped,
  type BlobSweepReport,
  type MoveAllBlockedQueueGroupsToDlqInput,
  type MoveAllBlockedQueueGroupsToDlqResult,
  type RunBlobCleanupCommand,
  type StreamDashboardInput,
  type OpsSignUpHealthInput,
  type SignUpHealth,
  type OpsDoorAnswer,
  type OpsUpgradeIdInput,
  type OpsUpgradeSendDiagnosticsInput,
  type OpsUpgradeListRunsInput,
  type OpsUpgradeListStepsInput,
  type OpsUpgradeListTenantsInput,
  type OpsUpgradeAttentionNotice,
  type OpsUpgradeReleasePage,
  type OpsUpgradeRun,
  type OpsUpgradeRunPage,
  type OpsUpgradeStatus,
  type OpsUpgradeStepDetail,
  type OpsUpgradeDiagnosticsAvailability,
  type OpsUpgradeDiagnosticsReceipt,
  type UpgradeDiagnosticsBundle,
  type OpsUpgradeStepPage,
  type OpsUpgradeTenantPage,
  type OpsUpgradeTargetSummary,
  type OpsServingProcess,
  type OpsFeatureFlagTarget,
  type OpsFindFeatureFlagTargetsInput,
  type OpsSearchFeatureFlagTargetsInput,
  tenantQueueCountInputSchema,
  type TenantQueueCount,
  type TenantQueueCountInput,
  clickHouseQueryErrorsInputSchema,
  type ClickHouseQueryErrorGroup,
  type ClickHouseQueryErrorsInput,
  type ClickHouseServerHealth,
  type OpsPlusAddressDomainCaller,
  type OpsPlusAddressDomainCeremony,
  type OpsPlusAddressDomainSignedDecision,
  type ModelShutdownMailRecipients,
  type ModelShutdownOrganizations,
} from "@langwatch/ops-contract";
import {
  OrganizationApi,
  type PlusAddressDomainDecision,
  type PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import type { FeatureSetup, ResourceOwnership, ServerRole } from "@langwatch/process";
import {
  ProjectApi,
  type ProjectApi as ProjectApiContract,
  type SearchProjectsResult,
} from "@langwatch/project-contract";
import { PromptApi } from "@langwatch/prompt-contract";
import { ScenarioApi } from "@langwatch/scenario-contract";
import {
  credentialsSecret,
  credentialsSecretPrevious,
  gatewayInternalSecret,
  sessionSecret,
} from "@langwatch/secrets/shared-secrets";
import { ShareApi, type ShareApi as ShareApiContract } from "@langwatch/share-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import type {
  MigrationPassSummary,
  SystemMigrationPass,
  SystemMigrationRunnerDeps,
} from "@langwatch/system-migrations";
import { type Instant, nowInstant } from "@langwatch/time";
import { TopicApi } from "@langwatch/topic-contract";
import { TraceApi } from "@langwatch/trace-contract";
import { SERVING_ROSTER_PRE_ROSTER_GRACE_MS, SERVING_ROSTER_TIMING } from "@langwatch/upgrade/gate";
import { isTenantMigrationStep } from "@langwatch/upgrade/step";
import { TenantStepSettleService } from "@langwatch/upgrade/step/tenant-state";
import { UserApi, type UserApi as UserApiContract } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import { UpgradeAlertsService } from "#features/upgrades/services/upgrade-alerts.service";
import { UpgradeDiagnosticsService } from "#features/upgrades/services/upgrade-diagnostics.service";
import { OpsExplainClickHouseRepository } from "#repositories/clickhouse/clickhouse.ops-explain.repository";
import type { OpsExplainClients } from "#repositories/ops-explain.repository";
import type { OpsRepositories } from "#repositories/ops.repositories";
import { callerBucketKeyOf } from "#rules/bug-report-screening.rules";
import { installationOf, installationPageOf } from "#rules/installation-name.rules";
import { toCallerKey, toDoorStatus, toExplainDoorAnswer } from "#rules/ops-door.rules";
import { OPS_OPERATOR_DOOR } from "#rules/ops-intake-refusal.rules";
import { BugReportInboxService } from "#services/bug-report-inbox.service";
import { BugReportIntakeService } from "#services/bug-report-intake.service";
import { BugReportScreeningService } from "#services/bug-report-screening.service";
import { ClickHouseServerReadService } from "#services/clickhouse-server-read.service";
import { OpsExplainService } from "#services/ops-clickhouse-explain.service";

import type { OpsChannels } from "../channels/ops.channels.ts";
import type { AnomalyDetectionTickResult } from "../eventing/ops-anomaly-detection.intent.ts";
import { GROUP_QUEUE_REAPER_PIPELINE_NAME } from "../eventing/ops-group-queue-reaper.pipeline.ts";
import { PLATFORM_OPERATOR_SEED_TENANT_ID } from "../eventing/ops-platform-operator-seed.process.ts";
import type { ProjectionReplayRun } from "../eventing/ops-projection-replay.events.ts";
import { OpsCheckupService } from "../features/checkup/services/ops-checkup.service.ts";
import { OpsMetricsCollectorService } from "../features/metrics/services/ops-metrics-collector.service.ts";
import { DefaultOpsSnapshotService } from "../features/metrics/services/ops-snapshot-reader.service.ts";
import { ReplayRetentionService } from "../features/replay/services/replay-retention.service.ts";
import {
  type ProjectionReplayRequestSender,
  ReplayService,
} from "../features/replay/services/replay.service.ts";
import { SystemMigrationLegacyMirrorService } from "../features/system-migrations/services/system-migration-legacy-mirror.service.ts";
import {
  type SystemMigrationPassRequestSender,
  SystemMigrationPassRequestsService,
} from "../features/system-migrations/services/system-migration-pass-requests.service.ts";
import { SystemMigrationPassService } from "../features/system-migrations/services/system-migration-pass.service.ts";
import {
  SystemMigrationRollbackFactsService,
  type TenantMigrationRolledBackSender,
} from "../features/system-migrations/services/system-migration-rollback-facts.service.ts";
import { OpsClickHouseRuntime } from "../repositories/clickhouse/clickhouse.ops-explain.repository.ts";
import { OpsQueueMetricsSourceRepository } from "../repositories/ops-queue-metrics-source.repository.ts";
import type { StorageFootprintRepository } from "../repositories/storage-footprint.repository.ts";
import { decideCloudOps } from "../rules/cloud-ops.rules.ts";
import { buildExplainQuery, redactQueryForAudit } from "../rules/ops-clickhouse-explain.rules.ts";
import { grantsAreStaffOnly } from "../rules/platform-operator-staff.rules.ts";
import { ownOperatorOf } from "../rules/plus-address-domain-signing.rules.ts";
import { MOVED_TO_OWNERS } from "../rules/system-migration-support.rules.ts";
import {
  type AdminAccess,
  AdminAccessService,
  type AdminAccessServiceOptions,
} from "../services/admin-access.service.ts";
import { AdminAuditService } from "../services/admin-audit.service.ts";
import type {
  AdminGrowthRetention,
  AdminSubscriptionRule,
} from "../services/admin-subscription-write.service.ts";
import { AnomalyDetectorService } from "../services/anomaly-detector.service.ts";
import { BlobStoreService } from "../services/blob-store.service.ts";
import { EventExplorerService } from "../services/event-explorer.service.ts";
import { EventingIntrospectionService } from "../services/eventing-introspection.service.ts";
import { FeatureFlagTargetDirectoryService } from "../services/feature-flag-target-directory.service.ts";
import { GroupQueueReaperService } from "../services/group-queue-reaper.service.ts";
import {
  type AdminAuditSink,
  ImpersonationService,
  type ImpersonationMemberships,
  type ImpersonationSessions,
} from "../services/impersonation.service.ts";
import { InsightScheduleOpsService } from "../services/insight-schedule-ops.service.ts";
import {
  type InstanceAdminAccounts,
  InstanceAdminService,
  type InstanceAdminShares,
  type OrganizationSsoRouting,
} from "../services/instance-admin.service.ts";
import { ManagerExplorerService } from "../services/manager-explorer.service.ts";
import { ModelShutdownMailService } from "../services/model-shutdown-mail.service.ts";
import { ModelShutdownUseService } from "../services/model-shutdown-use.service.ts";
import { OldWritersGoneService } from "../services/old-writers-gone.service.ts";
import { OpsHealthService } from "../services/ops-health.service.ts";
import { OpsUpgradeService } from "../services/ops-upgrade.service.ts";
import { OpsService } from "../services/ops.service.ts";
import {
  PlatformOperatorsService,
  type PlatformOperatorSeedOutcome,
  type PlatformOperatorSeedSettings,
} from "../services/platform-operators.service.ts";
import { PlusAddressDomainSigningService } from "../services/plus-address-domain-signing.service.ts";
import { ProcessAuditService } from "../services/process-audit.service.ts";
import { ProcessFleetCollectionService } from "../services/process-fleet-collection.service.ts";
import { QueueAuditService } from "../services/queue-audit.service.ts";
import { QueueClaimsIndexReadinessService } from "../services/queue-claims-index-readiness.service.ts";
import {
  QueueTenantClaimsFillService,
  type TenantClaimsFillInput,
  type TenantClaimsFillOutcome,
} from "../services/queue-tenant-claims-fill.service.ts";
import { QueueService } from "../services/queue.service.ts";
import { SchedulerAuditService } from "../services/scheduler-audit.service.ts";
import { SchedulerOpsService } from "../services/scheduler-ops.service.ts";
import { SeatSharingCheckService } from "../services/seat-sharing-check.service.ts";
import { SignUpHealthService } from "../services/sign-up-health.service.ts";
import {
  StorageStatsCollectionService,
  type StorageStatsInstance,
} from "../services/storage-stats-collection.service.ts";
import { StorageStatsGaugesService } from "../services/storage-stats-gauges.service.ts";
/** The instance admin methods that only read; every other one needs `ops:manage`. */
const ADMIN_READ_METHODS: ReadonlySet<string> = new Set([
  "getList",
  "getOne",
  "getMany",
  "getManyReference",
]);

/**
 * Who an operator request is attributed to: the impersonator where there is
 * one, so an instance admin read is recorded against the human who made it rather
 * than against the account they were borrowing.
 */
function actingIdentityOf(operator: OpsOperator): OpsOperator;
function actingIdentityOf(operator: OpsOperator | null): OpsOperator;
function actingIdentityOf(operator: OpsOperator | null): OpsOperator {
  if (!operator) return { id: "" };

  const { impersonator } = operator;

  if (!impersonator) return operator;

  return {
    ...operator,
    ...(impersonator.id === undefined ? {} : { id: impersonator.id }),
    ...(impersonator.email === undefined ? {} : { email: impersonator.email }),
  };
}

/** How far back an event-log search reaches when the caller names no bound. */
const EVENT_LOG_SEARCH_LOOKBACK_MS = 365 * 24 * 60 * 60 * 1000;

/** Who asks for the pass `upgrade` requests: the event's tenant, routed to the shared cluster. */
const UPGRADE_PASS_REQUESTER = PLATFORM_TENANT_ID;

/** What every audited row on the support inbox points at. */
const BUG_REPORT_TARGET_KIND = "bugReport";

const ADMIN_RESOURCE_NAMES: Readonly<Record<string, string>> = {
  organizations: "organization",
  subscriptions: "subscription",
  teams: "team",
};

/** One process ref, the triple every process-manager read is keyed by. */
type OpsProcessRef = {
  processName: string;
  projectId: string;
  processKey: string;
};

/**
 * Event-sourcing explorers typed with contract vocabulary, not Promise<unknown>; the concrete types
 * reach the client through the return type.
 */
export type OpsEventExplorer = {
  discoverAggregates(input: {
    projectionNames: string[];
    since: string;
    tenantIds: string[];
  }): Promise<AggregateDiscovery>;
  searchAggregates(input: {
    query: string;
    tenantIds: string[];
    sinceMs: number;
  }): Promise<AggregateSearchResult[]>;
  getAggregateEvents(input: {
    aggregateId: string;
    tenantId: string;
    limit: number;
  }): Promise<AggregateEventView[]>;
  computeProjectionState(input: {
    aggregateId: string;
    tenantId: string;
    projectionName: string;
    eventIndex: number;
  }): Promise<ProjectionStateAtEvent>;
};

export type OpsProcessExplorer = {
  getForAggregate(input: {
    aggregateType: string;
    projectId: string;
    aggregateId: string;
  }): Promise<AggregateProcessManager[]>;
  requeueDeadMessages(input: {
    processName: string;
    projectId: string;
    processKey: string;
    messageKeyPrefix?: string;
    requestedBy: string;
  }): Promise<{ requeued: number }>;
  getFleetSummary(): Promise<ProcessFleetSummary[]>;
  getDeadLetters(input: { processName?: string; page: number; pageSize: number }): Promise<{
    messages: DeadOutboxMessageView[];
    total: number;
    byProcess: DeadLetterCount[];
  }>;
  getDeadLetterCounts(): Promise<DeadLetterCount[]>;
  getInstances(input: {
    processName?: string;
    page: number;
    pageSize: number;
    search?: string;
  }): Promise<{ instances: ProcessInstanceRow[]; total: number }>;
  getUpcomingWakes(input: { limit: number }): Promise<ProcessWakeRow[]>;
  findInstanceDetail(input: { ref: OpsProcessRef }): Promise<ProcessInstanceDetail | null>;
  getOutbox(input: {
    ref: OpsProcessRef;
    page: number;
    pageSize: number;
  }): Promise<{ messages: ProcessOutboxMessageView[]; total: number }>;
  listRecentActions(input: { limit: number }): Promise<ProcessAuditEntryView[]>;
  wakeNow(input: { ref: OpsProcessRef; actorUserId: string }): Promise<{ woke: boolean }>;
  redriveDeadInstance(input: {
    ref: OpsProcessRef;
    actorUserId: string;
  }): Promise<{ requeued: number }>;
  redriveDeadMessage(input: {
    ref: OpsProcessRef;
    messageId: string;
    actorUserId: string;
  }): Promise<{ redriven: boolean }>;
  discardDeadMessage(input: {
    ref: OpsProcessRef;
    messageId: string;
    actorUserId: string;
  }): Promise<{ discarded: boolean }>;
  redriveDeadLetters(input: {
    processName?: string;
    actorUserId: string;
  }): Promise<{ redriven: number }>;
  discardDeadLetters(input: {
    processName?: string;
    actorUserId: string;
  }): Promise<{ discarded: number }>;
  getOutboxAttempts(input: { outboxId: string; projectId: string }): Promise<OutboxAttemptView[]>;
  releaseLapsedLease(input: {
    ref: OpsProcessRef;
    messageId: string;
    actorUserId: string;
  }): Promise<{ released: boolean }>;
};

/**
 * Typed with the contract's own vocabulary rather than `unknown`: as `unknown`,
 * the browser received `{}`, and every field the replay UI reads came back
 * unchecked.
 */
export type OpsReplayRunner = {
  getHistory(): Promise<ReplayHistoryEntry[]>;
  getHistoryPage(input: ReplayHistoryPageInput): Promise<ReplayHistoryPage>;
  findHistoryEntry(input: { runId: string }): Promise<ReplayHistoryEntry | null>;
  startReplay(input: {
    projectionNames: string[];
    since: string;
    tenantIds: string[];
    aggregateIds?: string[];
    fullRebuild?: boolean;
    description: string;
    userName: string;
    requestedByUserId: string;
  }): Promise<{ runId: string }>;
  getStatus(): Promise<ReplayStatus>;
  cancelReplay(): Promise<{ cancelled: boolean }>;
  /** The worker's half of a started run, fenced by the replay lock's holder. */
  executeReplay(run: ProjectionReplayRun): Promise<void>;
  connect(sender: ProjectionReplayRequestSender): void;
};

/**
 * The operations capability as the process composes it: the portable service
 * plus the explorers, the replay runner and the optional snapshot collector.
 */
export type OpsCapability = OpsService;

/** What the capability carries beside the operations: the explorers, replay and snapshot reader. */
export type OpsExplorers = Readonly<{
  eventExplorer: OpsEventExplorer;
  managerExplorer: OpsProcessExplorer;
  replay: OpsReplayRunner;
  snapshots: OpsSnapshotService | null;
}>;

/** What the process composes this feature's application from. */
export interface OpsAppDependencies {
  users: UserApiContract;
  /** The trace links a project holds, counted before its sharing is switched off. */
  shares: Pick<ShareApiContract, "countTraceShares">;
  auth: AuthApiContract;
  /**
   * Which of an organization's two routes decides its sign-in — the module that owns connections
   * answers, per organization.
   */
  identity: IdentityApiContract;
  /** The authorization engine, answering the migrations it registers. */
  authz: AuthzApiContract;
  /** Each tenant's retention, which a replay stamps on the rows it rebuilds. */
  retention: DataRetentionApiContract;
  projects: ProjectApiContract;
  auditLog: AuditLogApi;
  /** The organizations a person belongs to, so an impersonation is audited in each. */
  organizations: Pick<OrganizationApi, "organizationIdsForMember">;
  /** The report schedules the operator scheduler lists and controls. */
  automations: Pick<
    AutomationApi,
    "findAllReportSchedules" | "setReportScheduleActive" | "requestReportRun" | "clearReportRun"
  >;
  /** The daily insight schedules the operator scheduler lists; insight owns every write. */
  insights: Pick<InsightApi, "findOperatorDailySchedules">;
  /** The one live plan an organization holds, asked before Cloud admin writes a subscription. */
  billing: AdminSubscriptionRule;
}

/** The process-owned adapters used to make one Ops capability at boot. */
/**
 * Infrastructure, not a peer module: composed from the process's own
 * migration registry and ledger — the one thing here no module service owns.
 */
export interface OpsSystemMigrationRunner {
  getOverview(): Promise<OpsMigrationOverview[]>;
  listTenants(input: OpsUpgradeListTenantsInput): Promise<OpsUpgradeTenantPage>;
  getEnrollments(input: { requestedBy: string }): Promise<OpsMigrationEnrollmentListing>;
  searchOrganizations(input: { query: string }): Promise<OpsMigrationOrganizationMatch[]>;
  /**
   * Whether this migration's blast radius earns the rollback's guard. The
   * migration's own declaration decides, so this gate and the page that asks
   * for the confirmation cannot drift apart.
   */
  requiresOperatorConfirmation(input: { migrationName: string }): boolean;
  enroll(input: {
    organizationId: string;
    migrationName: string;
    actorUserId: string;
  }): Promise<void>;
  enrollCohort(input: {
    migrationName: string;
    sampleSize: number;
    actorUserId: string;
    includeEnterprise: boolean;
    includePrivateDataplane: boolean;
  }): Promise<OpsMigrationCohortResult>;
  withdraw(input: {
    organizationId: string;
    migrationName: string;
    actorUserId: string;
  }): Promise<void>;
  runForOrganization(input: {
    organizationId: string;
    migrationName: string;
    actorUserId: string;
  }): Promise<OpsMigrationTargetedRunResult>;
  /** Asks a worker for one pass now, as the operator; resolves once the request is recorded. */
  startPass(input: { actorUserId: string }): Promise<void>;
  /** One pass on this worker: a re-drive only when a tenant could still move. */
  executePass(input: { redrive: boolean }): Promise<void>;
  /** One pass of the tasks process's startup convergence, stopping at `signal`. */
  runConvergencePass(input: { signal: AbortSignal }): Promise<MigrationPassSummary>;
  assertLegacyWritersDrained(input: {
    migrationName: string;
    tenantId: string;
    minimumWriterGeneration: string;
    actorUserId: string;
  }): Promise<void>;
  rollBack(input: { migrationName: string; tenantId: string; actorUserId: string }): Promise<void>;
}

/** Team alert for a filed report. Best-effort: intake already succeeded. */
/** Audit sink for GroupQueue operator actions (specs/ops/dead-letter-recovery.feature). */
export type QueueControlAction =
  | "queue_redrive_dlq_groups"
  | "queue_discard_dlq_groups"
  | "queue_drain_group"
  | "queue_drain_tenant"
  | "queue_move_group_to_dlq"
  | "queue_move_all_blocked_to_dlq"
  | "queue_unblock_group"
  | "queue_unblock_all"
  | "queue_reap_stranded";

export interface QueueAuditSink {
  append(entry: {
    actorUserId: string;
    action: QueueControlAction;
    queueName: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export interface BugReportNotifier {
  notify(input: { report: BugReport }): Promise<void>;
  /** One notice that further reports this window are stored without an alert. */
  notifyAlertCapReached(input: { cap: number; windowSeconds: number }): Promise<void>;
}

/** The registered projections and event subscribers, as the process knows them. */
export interface OpsPipelineRegistry {
  listRegistrations(): OpsPipelineRegistrations;
}

/** The bound on an event-log search, as this deployment is configured. */
interface OpsEventLogWindowReader {
  read(): OpsEventLogSearchWindow;
}

/** Grafana deep-link configuration, or null where no Grafana is configured. */
interface OpsGrafanaLinks {
  findLinkConfig(): OpsGrafanaLinkConfig;
}

export interface OpsAppInfrastructure {
  createCapability(dependencies: OpsAppDependencies): OpsCapability;
  eventingIntrospection: OpsEventingIntrospection;
  pipelines: OpsPipelineRegistry;
  eventLogWindow: OpsEventLogWindowReader;
  grafana: OpsGrafanaLinks;
  /** The migration console and the worker's pass, over the peers' registries and ops' ledger. */
  createSystemMigrations(input: {
    dependencies: OpsAppDependencies;
    passRequests: SystemMigrationPassRequestsService;
    rollbackFacts: SystemMigrationRollbackFactsService;
  }): OpsSystemMigrationRunner;
  bugReportNotifier: BugReportNotifier;
  /** The ClickHouse account an operator EXPLAIN runs as. */
  explainClients: OpsExplainClients;
  /**
   * The operator secret the EXPLAIN door compares a caller's bearer with. Null
   * where this deployment configured none, which refuses every call.
   */
  findOpsApiKey(): string | null;
  /** The product-analytics target this deployment configured, for peers that send to it. */
  findProductAnalyticsTargets(): ProductAnalyticsTarget[];
  /**
   * Whether this deployment is production, for the explain service's own
   * fail-closed rule. Passed rather than read from the environment: a feature
   * package reads none.
   */
  isProduction: boolean;
  /** Whether ops's cloud-ops capability is on: Cloud admin answers nowhere else (§3.5). */
  cloudOps: boolean;
  /** What the one-time platform-operator seed reads; absent, the seed grants nobody. */
  operatorSeed?: PlatformOperatorSeedSettings;
}
type OpsRuntimeDependencies = Readonly<{
  ops: OpsCapability;
  /** Whether a caller manages an organization, which opens the checkup's details. */
  authz: Pick<AuthzApiContract, "hasPermission">;
  featureFlags: FeatureFlagApi;
  projects: ProjectApiContract;
  auditLog: AuditLogApi;
  apiKeys: ApiKeyApiContract;
  eventingIntrospection: OpsEventingIntrospection;
  pipelines: OpsPipelineRegistry;
  eventLogWindow: OpsEventLogWindowReader;
  grafana: OpsGrafanaLinks;
  systemMigrations: OpsSystemMigrationRunner;
  systemMigrationPassRequests: SystemMigrationPassRequestsService;
  systemMigrationRollbackFacts: SystemMigrationRollbackFactsService;
  inbox: BugReportInboxService;
  intake: BugReportIntakeService;
  /** The intake screening's summary read, for the staff ops function. */
  screening: BugReportScreeningService;
  explain: OpsExplainService;
  /** The shared ClickHouse's query log and health, for ops functions. */
  clickhouseServer: ClickHouseServerReadService;
  /** The rules dialog's target search; absent where a composition built none. */
  featureFlagTargets: FeatureFlagTargetDirectoryService | undefined;
  /** Settings, Checkup and the usage report; absent where a composition built none. */
  checkup: OpsCheckupService | undefined;
  /** The detector `ops_anomaly_detection` ticks; absent where a composition built none. */
  anomalies: AnomalyDetectorService | undefined;
  /** The measurement `ops_storage_stats` runs; absent where a composition built none. */
  storageStats: StorageStatsCollectionService | undefined;
  processFleet: ProcessFleetCollectionService | undefined;
  /** The daily check `ops_seat_sharing` runs; absent where a composition built none. */
  seatSharing: SeatSharingCheckService | undefined;
  /** The daily email run `ops_model_shutdown_mail` makes; absent where none was built. */
  modelShutdownMail: ModelShutdownMailService | undefined;
  /** The stranded-group reap `ops_group_queue_reaper` and the operator action run. */
  groupQueueReaper: GroupQueueReaperService;
  /** The orphaned-organization rate; absent where a composition built none. */
  signUpHealth: SignUpHealthService | undefined;
  /** The Operators page, the recovery task and the seed; absent where a composition built none. */
  platformOperators: PlatformOperatorsService | undefined;
  /** The signed Ops door to the plus-address allowlist; absent where a composition built none. */
  plusAddressDomainSigning: PlusAddressDomainSigningService | undefined;
  /** The Upgrades pages' reads over the upgrade ledger. */
  upgrades: OpsUpgradeService;
  /** The check `ops_upgrade_alerts` runs hourly; absent where a composition built none. */
  upgradeAlerts: UpgradeAlertsService | undefined;
  /** A failed step's redacted bundle, and sending it over Connect; absent where none was built. */
  upgradeDiagnostics: UpgradeDiagnosticsService | undefined;
  operatorSeed: PlatformOperatorSeedSettings | undefined;
  findOpsApiKey(): string | null;
  findProductAnalyticsTargets(): ProductAnalyticsTarget[];
  isProduction: boolean;
  cloudOps: boolean;
}>;

/** {@link OpsAppDependencies} plus the contract peers only `create()` itself reads. */
type OpsAppRuntimeDependencies = OpsAppDependencies &
  Readonly<{ apiKeys: ApiKeyApiContract; featureFlags: FeatureFlagApi }>;

type OpsSetup = FeatureSetup<
  typeof OpsModule.dependencies,
  OpsServerConfig,
  OpsRepositories,
  OpsChannels
>;

/** The badge's two integers, and when they were computed. */
interface OpsBadgeReading {
  blockedCount: number;
  dlqCount: number;
  /** Null when no snapshot collector is running: "we cannot say", not "all clear". */
  computedAt: OpsApiGetBadgeCountsOutput["computedAt"];
}

/** The role names main's checkup printed ("running as the web process"), not the role ids. */
const CHECKUP_ROLE_NAMES: Readonly<Record<ServerRole, string>> = {
  api: "web",
  worker: "worker",
  tasks: "migration",
};

export class OpsModule implements OpsApi {
  static readonly contract = OpsApi;
  static readonly dependencies = {
    users: UserApi,
    auth: AuthApi,
    identity: IdentityApi,
    authz: AuthzApi,
    retention: DataRetentionApi,
    // The same identity app, asked through its lookup surface for proved domains (D12).
    projects: ProjectApi,
    shares: ShareApi,
    auditLog: AuditLogApi,
    apiKeys: ApiKeyApi,
    featureFlags: FeatureFlagApi,
    // The checkup and the usage report ask each owner for its own facts.
    organizations: OrganizationApi,
    licensing: LicensingApi,
    entitlement: EntitlementApi,
    modelProviders: ModelProviderApi,
    datasets: DatasetApi,
    annotations: AnnotationApi,
    monitors: MonitorApi,
    evaluations: EvaluationApi,
    evaluators: EvaluatorApi,
    topics: TopicApi,
    experiments: ExperimentApi,
    prompts: PromptApi,
    workflows: WorkflowApi,
    automations: AutomationApi,
    insights: InsightApi,
    github: GithubApi,
    langy: LangyApi,
    dashboards: DashboardApi,
    traces: TraceApi,
    scenarios: ScenarioApi,
    gateway: GatewayApi,
    instantEvals: InstantEvalApi,
    codingAgents: CodingAgentApi,
    notifications: NotificationApi,
    storedObjects: StoredObjectApi,
    analytics: AnalyticsApi,
    billing: BillingApi,
  };
  static readonly config = opsConfig;
  static readonly secrets = {
    licensePrivateKey: licensingSecrets.licensePrivateKey,
    slackBugReportsBotToken: opsSecrets.slackBugReportsBotToken,
    /** The stores' own keys: credentials-reseal moves values from the previous to the current. */
    credentials: credentialsSecret,
    credentialsFallback: sessionSecret,
    credentialsPrevious: credentialsSecretPrevious,
    /** Signs the checkup's GET of the gateway's `/internal/control-plane`. */
    gatewayInternal: gatewayInternalSecret,
  } as const;
  static readonly publicConfig = opsBrowserConfig.project;

  /**
   * Builds this process's own {@link OpsAppInfrastructure} from ops' repositories, then composes
   * over it exactly as {@link OpsModule.fromInfrastructure} does: what a test still supplies.
   */
  static async create(setup: OpsSetup): Promise<OpsModule> {
    const cloudOps = await setup.secrets.into(OpsModule.secrets.licensePrivateKey, (privateKey) =>
      decideCloudOps({
        asked: setup.config.cloudOps,
        isLocalDevelopment: setup.config.nodeEnvironment === "development",
        privateKey,
        builtInPublicKey: DEFAULT_LICENSE_PUBLIC_KEY,
      }),
    );
    // One tracker: the queue-metrics writer records into it, the detector reads it.
    const { rateTracker } = setup.repositories;
    const logger = createLogger("langwatch:ops");
    const processFleet = ProcessFleetCollectionService.create({
      fleet: setup.repositories.processFleet,
      readings: setup.repositories.processFleetReadings,
      logger,
    });
    const infrastructure = buildOpsInfrastructure({
      bugReportNotifier: setup.channels.bugReportNotifier,
      declaredMigrationSteps: setup.declaredMigrationSteps,
      // Only the worker runs listed work; a tasks pass keeps reading the whole queue's depth.
      runListedWork: setup.role === "worker" ? setup.runListedWork : undefined,
      reportsFleetGauges: setup.role === "worker",
      collectsQueueMetrics: setup.role !== "tasks",
      processFleet,
      logger,
      config: setup.config,
      resources: setup.resources,
      repositories: setup.repositories,
      featureFlags: setup.dependencies.featureFlags,
      cloudOps,
    });

    const { dependencies, config, repositories } = setup;
    const checkup = OpsCheckupService.create({
      facts: {
        isSaas: config.isSaas,
        serviceVersion: releaseVersionOf(config),
        publicBaseUrl: config.publicBaseUrl,
        nodeEnvironment: config.nodeEnvironment,
        processRole: setup.role ? CHECKUP_ROLE_NAMES[setup.role] : "web",
      },
      config: setup.config,
      peers: {
        ...dependencies,
        auth: dependencies.auth,
        projects: dependencies.projects,
        users: dependencies.users,
        organizationDirectory: dependencies.organizations,
        providerTests: dependencies.modelProviders,
        projectDirectory: dependencies.projects,
        mail: dependencies.notifications,
        storage: dependencies.storedObjects,
        lwql: dependencies.analytics,
      },
      repositories: {
        postgres: repositories.postgresHealth,
        clickhouse: repositories.clickhouseHealth,
        redis: repositories.redisHealth,
        upgradeLedger: repositories.upgradeLedger,
        cloudLatestRelease: repositories.cloudLatestRelease,
        cloudNotices: repositories.cloudNotices,
      },
      channels: setup.channels,
      gatewayInternalSecret: await setup.secrets.into(
        OpsModule.secrets.gatewayInternal,
        (secret) => secret,
      ),
      // Read only when a report is taken, by which time `app` below exists.
      opsHealth: OpsHealthService.create({
        findDashboardData: () => app.findDashboardData(),
        getFleetSummary: () => app.getFleetSummary(),
        listSystemMigrations: () => app.listSystemMigrations(),
        getUpgradeStatus: () => app.getUpgradeStatus(),
      }),
    });

    const anomalies = AnomalyDetectorService.create({
      rateTracker,
      anomalyState: repositories.anomalyState,
      featureFlags: dependencies.featureFlags,
    });

    // Every process exports the gauges; only the process running `ops_storage_stats` measures.
    const storageReadings = repositories.storageReadings;
    StorageStatsGaugesService.create({ readings: storageReadings }).publish();
    const storageStats = StorageStatsCollectionService.create({
      resolveInstances: async () => [sharedStorageStatsInstance(repositories.storageFootprint)],
      readings: storageReadings,
      collectBackups: setup.config.collectClickHouseBackupMetrics,
      clusterName: setup.config.clickhouseCluster,
      logger,
    });

    const featureFlagTargets = FeatureFlagTargetDirectoryService.create({
      organizations: dependencies.organizations,
      projects: dependencies.projects,
      users: dependencies.users,
      plans: dependencies.entitlement,
    });
    const seatSharing = SeatSharingCheckService.create({
      organizationIds: repositories.organizationTenants,
      peers: {
        plans: dependencies.entitlement,
        organizations: dependencies.organizations,
        sessions: dependencies.auth,
        users: dependencies.users,
      },
      checks: repositories.seatSharingChecks,
      now: () => nowInstant().epochMilliseconds,
    });
    const modelShutdownMail = ModelShutdownMailService.create({
      uses: ModelShutdownUseService.create(dependencies),
      featureFlags: dependencies.featureFlags,
      organizations: dependencies.organizations,
      administrators: dependencies.authz,
      users: dependencies.users,
      notifications: dependencies.notifications,
      renderer: ReactEmailMailRenderer.create(),
      publicBaseUrl: config.publicBaseUrl,
      now: nowInstant,
    });

    const isCloud = config.isSaas || cloudOps;
    const upgradeDiagnostics = UpgradeDiagnosticsService.create({
      ledger: repositories.upgradeLedger,
      licensing: dependencies.licensing,
      deployment: {
        imageRelease: releaseVersionOf(config),
        chartVersion: config.usageStats.chartVersion ?? null,
        installMethod: config.usageStats.installMethod ?? "self-hosted",
      },
      automaticDisabled: config.upgradeDiagnosticsAutoSendDisabled,
    });
    const operatorsPage = installationPageOf({
      baseUrl: config.publicBaseUrl,
      path: "/ops/operators",
    });
    const platformOperators = PlatformOperatorsService.create({
      authz: dependencies.authz,
      users: dependencies.users,
      organizations: dependencies.organizations,
      mail: dependencies.notifications,
      deployment: {
        cloud: config.isSaas || cloudOps,
        isLocalDevelopment: config.nodeEnvironment === "development",
      },
      notice: {
        mail: dependencies.notifications,
        renderer: ReactEmailMailRenderer.create(),
        installation: installationOf(config.publicBaseUrl),
        operatorsUrl: operatorsPage.kind === "web" ? operatorsPage.url.toString() : null,
      },
    });
    const app = OpsModule.fromInfrastructure({
      infrastructure,
      dependencies,
      repositories,
      callerBucketKey: await setup.secrets.into(OpsModule.secrets.credentials, (credentials) =>
        setup.secrets.into(OpsModule.secrets.credentialsFallback, (session) => {
          const secret = (credentials ?? session)?.trim();
          return secret ? callerBucketKeyOf({ secret }) : undefined;
        }),
      ),
      checkup,
      anomalies,
      storageStats,
      processFleet,
      seatSharing,
      modelShutdownMail,
      signUpHealth: SignUpHealthService.create({
        organizations: dependencies.organizations,
        identity: dependencies.identity,
      }),
      platformOperators,
      plusAddressDomainSigning: PlusAddressDomainSigningService.create({
        auth: dependencies.auth,
        organizations: dependencies.organizations,
        now: nowInstant,
      }),
      upgradeAlerts: UpgradeAlertsService.create({
        ledger: repositories.upgradeLedger,
        operators: platformOperators,
        mail: dependencies.notifications,
        renderer: ReactEmailMailRenderer.create(),
        upgradesUrl: `${(config.publicBaseUrl ?? "").replace(/\/$/, "")}/ops/upgrades`,
        audience: isCloud ? "langwatch-cloud" : "self-hosted",
        ...(isCloud ? {} : { diagnostics: upgradeDiagnostics }),
      }),
      upgradeDiagnostics,
      featureFlagTargets,
      clickhouseServer: ClickHouseServerReadService.create({
        repository: repositories.clickhouseServer,
        cluster: setup.config.clickhouseCluster,
      }),
    });
    return app;
  }

  /**
   * Composes over an already-built {@link OpsAppInfrastructure}. Kept because every unit
   * test's fixture still builds one directly rather than booting a process.
   */
  static fromInfrastructure(setup: {
    infrastructure: OpsAppInfrastructure;
    dependencies: OpsAppRuntimeDependencies;
    repositories: OpsRepositories;
    /** Keys stored bug report caller buckets; without a deployment secret, one per process. */
    callerBucketKey?: string;
    checkup?: OpsCheckupService;
    anomalies?: AnomalyDetectorService;
    storageStats?: StorageStatsCollectionService;
    processFleet?: ProcessFleetCollectionService;
    seatSharing?: SeatSharingCheckService;
    modelShutdownMail?: ModelShutdownMailService;
    signUpHealth?: SignUpHealthService;
    platformOperators?: PlatformOperatorsService;
    plusAddressDomainSigning?: PlusAddressDomainSigningService;
    upgradeAlerts?: UpgradeAlertsService;
    upgradeDiagnostics?: UpgradeDiagnosticsService;
    featureFlagTargets?: FeatureFlagTargetDirectoryService;
    clickhouseServer?: ClickHouseServerReadService;
  }): OpsModule {
    const { infrastructure: members, dependencies, repositories } = setup;

    const inbox = BugReportInboxService.create({ reports: repositories.bugReports });
    const screening = BugReportScreeningService.create({
      reports: repositories.bugReports,
      counters: repositories.bugReportRateLimit,
      callerBucketKey: setup.callerBucketKey ?? randomBytes(32).toString("hex"),
    });
    const systemMigrationPassRequests = SystemMigrationPassRequestsService.create();
    const systemMigrationRollbackFacts = SystemMigrationRollbackFactsService.create();

    return new OpsModule({
      ops: members.createCapability(dependencies),
      authz: dependencies.authz,
      inbox,
      intake: BugReportIntakeService.create({
        reports: repositories.bugReports,
        rateLimiter: repositories.bugReportRateLimit,
        notifier: members.bugReportNotifier,
        screening,
      }),
      screening,
      apiKeys: dependencies.apiKeys,
      featureFlags: dependencies.featureFlags,
      projects: dependencies.projects,
      auditLog: dependencies.auditLog,
      eventingIntrospection: members.eventingIntrospection,
      pipelines: members.pipelines,
      eventLogWindow: members.eventLogWindow,
      grafana: members.grafana,
      systemMigrations: members.createSystemMigrations({
        dependencies,
        passRequests: systemMigrationPassRequests,
        rollbackFacts: systemMigrationRollbackFacts,
      }),
      systemMigrationPassRequests,
      systemMigrationRollbackFacts,
      explain: OpsExplainService.create({
        repository: OpsExplainClickHouseRepository.create({
          resolver: members.explainClients,
        }),
      }),
      checkup: setup.checkup,
      upgrades: OpsUpgradeService.create({
        ledger: repositories.upgradeLedger,
        routes: repositories.clickhouseRoutes,
        // A process without the checkup cannot tell self-hosted apart, so it tells no member.
        isSaas: setup.checkup?.isSaas ?? true,
        ...(setup.checkup ? { cloudReleases: setup.checkup.usageReports } : {}),
      }),
      anomalies: setup.anomalies,
      storageStats: setup.storageStats,
      processFleet: setup.processFleet,
      seatSharing: setup.seatSharing,
      modelShutdownMail: setup.modelShutdownMail,
      groupQueueReaper: GroupQueueReaperService.create({
        repository: repositories.groupQueueReaper,
        audit: QueueAuditService.create({ auditLog: dependencies.auditLog }),
      }),
      signUpHealth: setup.signUpHealth,
      platformOperators: setup.platformOperators,
      plusAddressDomainSigning: setup.plusAddressDomainSigning,
      upgradeAlerts: setup.upgradeAlerts,
      upgradeDiagnostics: setup.upgradeDiagnostics,
      featureFlagTargets: setup.featureFlagTargets,
      clickhouseServer:
        setup.clickhouseServer ??
        ClickHouseServerReadService.create({ repository: repositories.clickhouseServer }),
      operatorSeed: members.operatorSeed,
      findOpsApiKey: () => members.findOpsApiKey(),
      findProductAnalyticsTargets: () => members.findProductAnalyticsTargets(),
      isProduction: members.isProduction,
      cloudOps: members.cloudOps,
    });
  }

  readonly #dependencies: OpsRuntimeDependencies;

  private constructor(dependencies: OpsRuntimeDependencies) {
    this.#dependencies = dependencies;
  }

  /** Whether this identity holds `ops:view` at the platform tier: the platform-operator grant. */
  isAdmin(identity: AdminIdentity): Promise<boolean> {
    return this.#dependencies.ops.isAdmin(identity);
  }

  // -- the rules the transport used to hold ----------------------------------

  /**
   * Extra gate on destructive operator writes: signed-in (not impersonated), typed confirmation,
   * because damage is silent.
   */
  assertDestructiveOperator(operator: OpsOperator | null, confirmation: string | undefined): void {
    if (!operator) throw new OpsOperatorSessionRequiredError();
    if (operator.impersonator) throw new OpsImpersonatedOperatorRefusedError();
    if (!confirmation) throw new OpsConfirmationRequiredError();
  }

  /** The collected dashboard, or null when no snapshot collector is running. */
  findDashboardData(): DashboardData | null {
    return this.#dependencies.ops.snapshots?.findDashboardData() ?? null;
  }

  /**
   * The two integers the global ops badge renders. Without a snapshot collector, null means "we
   * cannot say", not "all clear".
   */
  badgeCounts(): OpsBadgeReading {
    const snapshots = this.#dependencies.ops.snapshots;
    if (!snapshots) return { blockedCount: 0, dlqCount: 0, computedAt: null };
    return snapshots.getBadgeCounts();
  }

  /** The live dashboard feed. Yields nothing when no collector is running. */
  async *streamDashboard(input: StreamDashboardInput): AsyncIterable<DashboardData> {
    const snapshots = this.#dependencies.ops.snapshots;
    if (!snapshots) return;
    yield* snapshots.streamDashboard(input);
  }

  /** One queue group, raising a not-found rather than answering null. */
  async getQueueGroup(input: { queueName: string; groupId: string }): Promise<GroupInfo> {
    const group = await this.#dependencies.ops.findQueueGroup(input);
    if (!group) {
      throw new NotFoundError(
        "not_found",
        { resource: "Queue group", id: input.groupId },
        {
          meta: { queueName: input.queueName },
        },
      );
    }
    return group;
  }

  /**
   * One aggregate's state under one projection, at one event index. An answer
   * with no `aggregateType` means the projection name matched nothing — a
   * not-found, not a half-filled result the caller has to inspect.
   */
  async computeProjectionState(input: {
    aggregateId: string;
    tenantId: string;
    projectionName: string;
    eventIndex: number;
  }): Promise<ProjectionStateAtEvent> {
    const state = await this.#dependencies.ops.eventExplorer.computeProjectionState(input);
    if (!state.aggregateType) {
      throw new NotFoundError("not_found", { resource: "Projection", id: input.projectionName });
    }
    return state;
  }

  /** Currently-active tenant anomalies, hard tier first. */
  listAnomalies(): Promise<Anomaly[]> {
    return this.#dependencies.ops.listAnomalies();
  }

  /** Dismisses one tenant anomaly. */
  dismissAnomaly(input: { tenantId: string; kind: AnomalyKind }): Promise<boolean> {
    return this.#dependencies.ops.dismissAnomaly(input);
  }

  /** The project lookup behind the operator's tenant pickers. */
  searchProjects(input: {
    query: string;
    organizationId?: string;
    limit?: number;
  }): Promise<SearchProjectsResult[]> {
    return this.#dependencies.projects.searchByQuery(input);
  }

  // -- feature flags ---------------------------------------------------------

  getSignUpHealth(input: OpsSignUpHealthInput): Promise<SignUpHealth> {
    return this.#signUpHealth.getSignUpHealth(input);
  }

  async featureFlagCatalogue(): Promise<OperatorFeatureFlagCatalogue> {
    return this.#dependencies.featureFlags.listOperatorCatalogue();
  }

  searchFeatureFlagTargets(
    input: OpsSearchFeatureFlagTargetsInput,
  ): Promise<OpsFeatureFlagTarget[]> {
    return this.#featureFlagTargets().search(input);
  }

  findFeatureFlagTargets(input: OpsFindFeatureFlagTargetsInput): Promise<OpsFeatureFlagTarget[]> {
    return this.#featureFlagTargets().find(input);
  }

  #featureFlagTargets(): FeatureFlagTargetDirectoryService {
    const service = this.#dependencies.featureFlagTargets;
    if (!service) throw new OpsCapabilityUnavailableError("the feature flag target directory");
    return service;
  }

  /** Turns one registered flag on or off. */
  async setFeatureFlagEnabled(input: {
    key: string;
    enabled: boolean;
    lastEditedBy: string | null;
  }): Promise<void> {
    this.requireRegisteredFlag(input.key);
    await this.#dependencies.featureFlags.setEnabled(input);
  }

  /** Replaces one registered flag's targeting rules. */
  async setFeatureFlagRules(input: {
    key: string;
    rules: FeatureFlagRules;
    lastEditedBy: string | null;
  }): Promise<void> {
    this.requireRegisteredFlag(input.key);
    await this.#dependencies.featureFlags.setRules(input);
  }

  /**
   * Deliberately permissive about the key: the catalogue surfaces orphan rows
   * so operators can delete them, and validating the key here would break
   * exactly that cleanup path.
   */
  clearFeatureFlag(input: { key: string; lastEditedBy: string | null }): Promise<void> {
    return this.#dependencies.featureFlags.clearStoredFlag(input);
  }

  discoverAggregates(input: DiscoverAggregatesInput): Promise<AggregateDiscovery> {
    return this.#dependencies.ops.eventExplorer.discoverAggregates(input);
  }

  /**
   * The event-log search. A caller naming no lower bound gets the explorer's
   * own default lookback, which lives here so two doors cannot disagree about
   * how far back the same question reaches.
   */
  searchAggregates(input: {
    query: string;
    tenantIds: string[];
    sinceMs?: number | undefined;
  }): Promise<AggregateSearchResult[]> {
    return this.#dependencies.ops.eventExplorer.searchAggregates({
      query: input.query,
      tenantIds: input.tenantIds,
      sinceMs: input.sinceMs ?? nowInstant().epochMilliseconds - EVENT_LOG_SEARCH_LOOKBACK_MS,
    });
  }

  getAggregateEvents(input: GetAggregateEventsInput): Promise<AggregateEventView[]> {
    return this.#dependencies.ops.eventExplorer.getAggregateEvents(input);
  }

  getForAggregate(input: GetForAggregateInput): Promise<AggregateProcessManager[]> {
    return this.#dependencies.ops.managerExplorer.getForAggregate(input);
  }

  requeueDeadMessages(input: RequeueDeadMessagesInput): Promise<RequeueDeadMessagesResult> {
    return this.#dependencies.ops.managerExplorer.requeueDeadMessages(input);
  }

  getFleetSummary(): Promise<ProcessFleetSummary[]> {
    return this.#dependencies.ops.managerExplorer.getFleetSummary();
  }
  getDeadLetters(input: GetDeadLettersInput): Promise<GetDeadLettersResult> {
    return this.#dependencies.ops.managerExplorer.getDeadLetters(input);
  }
  getDeadLetterCounts(): Promise<DeadLetterCount[]> {
    return this.#dependencies.ops.managerExplorer.getDeadLetterCounts();
  }
  getInstances(input: GetInstancesInput): Promise<GetInstancesResult> {
    return this.#dependencies.ops.managerExplorer.getInstances(input);
  }
  getUpcomingWakes(input: GetUpcomingWakesInput): Promise<ProcessWakeRow[]> {
    return this.#dependencies.ops.managerExplorer.getUpcomingWakes(input);
  }
  findInstanceDetail(input: FindInstanceDetailInput): Promise<ProcessInstanceDetail | null> {
    return this.#dependencies.ops.managerExplorer.findInstanceDetail(input);
  }
  getOutbox(input: GetOutboxInput): Promise<GetOutboxResult> {
    return this.#dependencies.ops.managerExplorer.getOutbox(input);
  }
  listRecentActions(input: ListRecentActionsInput): Promise<ProcessAuditEntryView[]> {
    return this.#dependencies.ops.managerExplorer.listRecentActions(input);
  }
  wakeNow(input: WakeNowInput): Promise<WakeNowResult> {
    return this.#dependencies.ops.managerExplorer.wakeNow(input);
  }
  redriveDeadInstance(input: RedriveDeadInstanceInput): Promise<RedriveDeadInstanceResult> {
    return this.#dependencies.ops.managerExplorer.redriveDeadInstance(input);
  }
  redriveDeadMessage(input: RedriveDeadMessageInput): Promise<RedriveDeadMessageResult> {
    return this.#dependencies.ops.managerExplorer.redriveDeadMessage(input);
  }
  discardDeadMessage(input: DiscardDeadMessageInput): Promise<DiscardDeadMessageResult> {
    return this.#dependencies.ops.managerExplorer.discardDeadMessage(input);
  }
  redriveDeadLetters(input: RedriveDeadLettersInput): Promise<RedriveDeadLettersResult> {
    return this.#dependencies.ops.managerExplorer.redriveDeadLetters(input);
  }
  discardDeadLetters(input: DiscardDeadLettersInput): Promise<DiscardDeadLettersResult> {
    return this.#dependencies.ops.managerExplorer.discardDeadLetters(input);
  }
  getOutboxAttempts(input: GetOutboxAttemptsInput): Promise<OutboxAttemptView[]> {
    return this.#dependencies.ops.managerExplorer.getOutboxAttempts(input);
  }
  releaseLapsedLease(input: ReleaseLapsedLeaseInput): Promise<ReleaseLapsedLeaseResult> {
    return this.#dependencies.ops.managerExplorer.releaseLapsedLease(input);
  }
  getHistory(): Promise<ReplayHistoryEntry[]> {
    return this.#dependencies.ops.replay.getHistory();
  }
  getHistoryPage(input: ReplayHistoryPageInput): Promise<ReplayHistoryPage> {
    return this.#dependencies.ops.replay.getHistoryPage(input);
  }
  findHistoryEntry(input: FindHistoryEntryInput): Promise<ReplayHistoryEntry | null> {
    return this.#dependencies.ops.replay.findHistoryEntry(input);
  }
  /** `requestedByUserId` files the request under the operator; a start naming none is refused. */
  startReplay(input: StartReplayInput): Promise<StartReplayResult> {
    const { requestedByUserId } = input;
    if (requestedByUserId === undefined) {
      return Promise.reject(new OpsOperatorSessionRequiredError());
    }
    return this.#dependencies.ops.replay.startReplay({ ...input, requestedByUserId });
  }
  getStatus(): Promise<ReplayStatus> {
    return this.#dependencies.ops.replay.getStatus();
  }
  cancelReplay(): Promise<CancelReplayResult> {
    return this.#dependencies.ops.replay.cancelReplay();
  }

  startImpersonation(input: StartImpersonationInput): Promise<void> {
    return this.#dependencies.ops.startImpersonation(input);
  }
  stopImpersonation(input: StopImpersonationInput): Promise<void> {
    return this.#dependencies.ops.stopImpersonation(input);
  }

  async startAdminImpersonation(
    input: StartAdminImpersonationInput,
  ): Promise<AdminImpersonationStarted> {
    const staff = actingIdentityOf(input.actor);
    const session = this.#adminSession(input.session);

    await this.#dependencies.ops.startImpersonation({
      sessionId: session.id,
      impersonatorUserId: staff.id,
      userIdToImpersonate: input.userIdToImpersonate,
      reason: input.reason,
      req: input.req,
    });

    return { message: "Impersonation started" } as const;
  }

  async stopAdminImpersonation(
    input: StopAdminImpersonationInput,
  ): Promise<AdminImpersonationStopped> {
    const session = this.#adminSession(input.session);

    await this.#dependencies.ops.stopImpersonation({ sessionId: session.id });

    return { message: "Impersonation ended" } as const;
  }

  async runAdminOperation(input: RunAdminOperationInput): Promise<AdminOperationResult> {
    // The door asked ops:view; a write method is the one question that depends on the body.
    if (!ADMIN_READ_METHODS.has(input.method)) {
      await this.#admitHiddenStaff({ operator: input.actor, permission: "ops:manage" });
    }
    const staff = actingIdentityOf(input.actor);
    const resource = adminResourceNameSchema.safeParse(
      ADMIN_RESOURCE_NAMES[input.resource] ?? input.resource,
    );

    if (!resource.success) {
      throw new ValidationError("Unknown admin resource", {
        meta: { fieldErrors: { resource: ["This isn't a resource the admin API serves."] } },
      });
    }
    if (resource.data === "subscription") this.#refuseWithoutCloudOps();

    return this.#dependencies.ops.adminOperation({
      resource: resource.data,
      method: input.method,
      params: input.params,
      actorId: staff.id,
      req: input.req,
    });
  }

  #adminSession(session: StopAdminImpersonationInput["session"]): { id: string } {
    if (!session) throw new AdminSessionExpiredError();

    return session;
  }
  listBlobQueues(): Promise<string[]> {
    return this.#dependencies.ops.listBlobQueues();
  }
  getBlobStoreStats(): Promise<OpsBlobStoreStats> {
    return this.#dependencies.ops.getBlobStoreStats();
  }
  listBlobs(input: ListBlobsInput): Promise<OpsBlobPage> {
    return this.#dependencies.ops.listBlobs(input);
  }
  findBlob(input: GetBlobInput): Promise<OpsBlobSummary | null> {
    return this.#dependencies.ops.findBlob(input);
  }
  async runBlobCleanup({
    operator,
    confirm,
    ...command
  }: RunBlobCleanupCommand): Promise<BlobSweepReport> {
    if (!command.dryRun) this.assertDestructiveOperator(operator, confirm);

    return this.#dependencies.ops.runBlobCleanup(command);
  }
  deleteBlob(input: DeleteBlobInput): Promise<DeleteBlobResult> {
    return this.#dependencies.ops.deleteBlob(input);
  }
  listScheduledJobs(input: ListScheduledJobsInput): Promise<OpsScheduledJob[]> {
    return this.#dependencies.ops.listScheduledJobs(input);
  }
  setScheduleActive(input: SetScheduleActiveInput): Promise<OpsScheduledJob> {
    return this.#dependencies.ops.setScheduleActive(input);
  }
  clearStuckScheduleSlot(input: ScheduleControlInput): Promise<OpsScheduledJob> {
    return this.#dependencies.ops.clearStuckScheduleSlot(input);
  }
  runScheduleNow(input: ScheduleControlInput): Promise<OpsScheduledJob> {
    return this.#dependencies.ops.runScheduleNow(input);
  }
  listQueues(): Promise<QueueSummaryInfo[]> {
    return this.#dependencies.ops.listQueues();
  }
  getBlockedQueueSummary(): Promise<OpsBlockedSummary> {
    return this.#dependencies.ops.getBlockedQueueSummary();
  }
  listAllQueueDlqGroups(): Promise<OpsQueueDlqGroupWithQueue[]> {
    return this.#dependencies.ops.listAllQueueDlqGroups();
  }
  countQueueGroupsForTenants(input: TenantQueueCountInput): Promise<TenantQueueCount[]> {
    return this.#dependencies.ops.countQueueGroupsForTenants(
      tenantQueueCountInputSchema.parse(input),
    );
  }
  findClickHouseQueryErrors(
    input: ClickHouseQueryErrorsInput,
  ): Promise<ClickHouseQueryErrorGroup[]> {
    return this.#dependencies.clickhouseServer.findQueryErrors(
      clickHouseQueryErrorsInputSchema.parse(input),
    );
  }
  getClickHouseHealth(): Promise<ClickHouseServerHealth> {
    return this.#dependencies.clickhouseServer.getHealth();
  }
  pauseQueuePipeline(input: PauseQueuePipelineInput): Promise<void> {
    return this.#dependencies.ops.pauseQueuePipeline(input);
  }
  unpauseQueuePipeline(input: UnpauseQueuePipelineInput): Promise<void> {
    return this.#dependencies.ops.unpauseQueuePipeline(input);
  }
  listPausedQueueKeys(input: ListPausedQueueKeysInput): Promise<string[]> {
    return this.#dependencies.ops.listPausedQueueKeys(input);
  }
  pauseQueueTenant(input: PauseQueueTenantInput): Promise<void> {
    return this.#dependencies.ops.pauseQueueTenant(input);
  }
  unpauseQueueTenant(input: UnpauseQueueTenantInput): Promise<void> {
    return this.#dependencies.ops.unpauseQueueTenant(input);
  }
  listPausedQueueTenants(input: ListPausedQueueTenantsInput): Promise<string[]> {
    return this.#dependencies.ops.listPausedQueueTenants(input);
  }
  listQueueDlqGroups(input: ListQueueDlqGroupsInput): Promise<OpsQueueDlqGroup[]> {
    return this.#dependencies.ops.listQueueDlqGroups(input);
  }
  discoverQueueNames(): Promise<string[]> {
    return this.#dependencies.ops.discoverQueueNames();
  }
  scanQueues(input: ScanQueuesInput): Promise<QueueInfo[]> {
    return this.#dependencies.ops.scanQueues(input);
  }
  readQueuePendingDrift(input: ReadQueuePendingDriftInput): Promise<number> {
    return this.#dependencies.ops.readQueuePendingDrift(input);
  }
  listPausedSchedules(input: ListPausedSchedulesInput): Promise<ListPausedSchedulesResult> {
    return this.#dependencies.ops.listPausedSchedules(input);
  }
  listSchedulerActions(input: ListSchedulerActionsInput): Promise<SchedulerAuditEntryView[]> {
    return this.#dependencies.ops.listSchedulerActions(input);
  }
  listInsightSchedules(input: ListInsightSchedulesInput): Promise<OpsInsightSchedule[]> {
    return this.#dependencies.ops.listInsightSchedules(input);
  }
  listQueueGroups(input: ListQueueGroupsInput): Promise<OpsQueueGroupsPage> {
    return this.#dependencies.ops.listQueueGroups(input);
  }
  findQueueGroup(input: FindQueueGroupInput): Promise<GroupInfo | null> {
    return this.#dependencies.ops.findQueueGroup(input);
  }
  listQueueGroupJobs(input: ListQueueGroupJobsInput): Promise<OpsQueueJobsPage> {
    return this.#dependencies.ops.listQueueGroupJobs(input);
  }
  listParkedQueueGroups(input: ListParkedQueueGroupsInput): Promise<OpsParkedGroupsPage> {
    return this.#dependencies.ops.listParkedQueueGroups(input);
  }
  unblockQueueGroup(input: UnblockQueueGroupInput): Promise<UnblockQueueGroupResult> {
    return this.#dependencies.ops.unblockQueueGroup(input);
  }
  unblockAllQueueGroups(input: UnblockAllQueueGroupsInput): Promise<UnblockAllQueueGroupsResult> {
    return this.#dependencies.ops.unblockAllQueueGroups(input);
  }
  drainQueueGroup(input: DrainQueueGroupInput): Promise<DrainQueueGroupResult> {
    return this.#dependencies.ops.drainQueueGroup(input);
  }
  retryBlockedQueueJob(input: RetryBlockedQueueJobInput): Promise<RetryBlockedQueueJobResult> {
    return this.#dependencies.ops.retryBlockedQueueJob(input);
  }
  drainQueueTenant(input: DrainQueueTenantInput): Promise<DrainQueueTenantResult> {
    return this.#dependencies.ops.drainQueueTenant(input);
  }
  moveQueueGroupToDlq(input: MoveQueueGroupToDlqInput): Promise<MoveQueueGroupToDlqResult> {
    return this.#dependencies.ops.moveQueueGroupToDlq(input);
  }
  moveAllBlockedQueueGroupsToDlq(
    input: MoveAllBlockedQueueGroupsToDlqInput,
  ): Promise<MoveAllBlockedQueueGroupsToDlqResult> {
    return this.#dependencies.ops.moveAllBlockedQueueGroupsToDlq(input);
  }
  replayQueueGroupFromDlq(
    input: ReplayQueueGroupFromDlqInput,
  ): Promise<ReplayQueueGroupFromDlqResult> {
    return this.#dependencies.ops.replayQueueGroupFromDlq(input);
  }
  replayAllQueueGroupsFromDlq(
    input: ReplayAllQueueGroupsFromDlqInput,
  ): Promise<ReplayAllQueueGroupsFromDlqResult> {
    return this.#dependencies.ops.replayAllQueueGroupsFromDlq(input);
  }
  redriveQueueDlqGroups(input: RedriveQueueDlqGroupsInput): Promise<RedriveQueueDlqGroupsResult> {
    return this.#dependencies.ops.redriveQueueDlqGroups(input);
  }
  discardQueueDlqGroups(input: DiscardQueueDlqGroupsInput): Promise<DiscardQueueDlqGroupsResult> {
    return this.#dependencies.ops.discardQueueDlqGroups(input);
  }
  canaryRedriveQueueDlq(input: CanaryRedriveQueueDlqInput): Promise<CanaryRedriveQueueDlqResult> {
    return this.#dependencies.ops.canaryRedriveQueueDlq(input);
  }
  canaryUnblockQueueGroups(
    input: CanaryUnblockQueueGroupsInput,
  ): Promise<CanaryUnblockQueueGroupsResult> {
    return this.#dependencies.ops.canaryUnblockQueueGroups(input);
  }
  getQueueDrainPreview(input: GetQueueDrainPreviewInput): Promise<OpsQueueDrainPreview> {
    return this.#dependencies.ops.getQueueDrainPreview(input);
  }
  reconcileQueuePending(input: ReconcileQueuePendingInput): Promise<OpsQueueReconcileOutcome> {
    return this.#dependencies.ops.reconcileQueuePending(input);
  }
  /** The one paced walk that lists claims made before the claimed-groups index (ADR-092). */
  fillQueueTenantClaims(input: TenantClaimsFillInput): Promise<TenantClaimsFillOutcome> {
    return this.#dependencies.ops.fillQueueTenantClaims(input);
  }
  listParkedQueueTenants(input: ListParkedQueueTenantsInput): Promise<OpsParkedTenantsPage> {
    return this.#dependencies.ops.listParkedQueueTenants(input);
  }

  // -- the platform-tier gate ------------------------------------------------

  /**
   * The caller's operator reach, as an answer rather than a refusal: the
   * global menu polls it on every page load, so a non-operator gets
   * `{ kind: "none" }` and not a console full of errors (lw#3584).
   */
  async operatorScope(operator: OpsOperator | null): Promise<OpsScope> {
    return (await this.#operatorOf({ operator, permission: "ops:view" }))
      ? { kind: "platform" }
      : { kind: "none" };
  }

  /**
   * The one gate every operator procedure passes: the platform-operator grant,
   * asked of authz at the platform tier — there is no scope id in the request.
   * Silent-damage writes pass a second gate too (destructive-operator checks).
   */
  async admitOperator(
    operator: OpsOperator | null,
    permission: OpsOperatorPermission,
  ): Promise<void> {
    if (!(await this.#operatorOf({ operator, permission }))) {
      throw new OpsOperatorRequiredError(permission);
    }
  }

  /**
   * The staff list refused as not-found, so a probe learns nothing about the
   * surface, and only where the cloud-ops capability is on.
   */
  async admitCloudAdmin(operator: OpsOperator | null): Promise<OpsOperator> {
    const staff = await this.#admitHiddenStaff({ operator, permission: "ops:view" });
    this.#refuseWithoutCloudOps();

    return staff;
  }

  offersCloudOps(): boolean {
    return this.#dependencies.cloudOps;
  }

  async #admitHiddenStaff({
    operator,
    permission,
  }: {
    operator: OpsOperator | null;
    permission: OpsOperatorPermission;
  }): Promise<OpsOperator> {
    if (!(await this.#operatorOf({ operator, permission }))) {
      throw new AdminSurfaceHiddenError();
    }

    return actingIdentityOf(operator);
  }

  /**
   * The acting operator, or nothing where the caller does not hold the grant. An
   * impersonating operator is read by the impersonator's grant, for reads only:
   * `ops:manage` waits until they are signed in as themselves (ADR-092).
   */
  async #operatorOf({
    operator,
    permission,
  }: {
    operator: OpsOperator | null;
    permission: OpsOperatorPermission;
  }): Promise<OpsOperator | null> {
    if (!operator) return null;
    if (operator.impersonator && permission === "ops:manage") {
      throw new OpsImpersonatedOperatorRefusedError();
    }

    const held = await this.#dependencies.ops.holds({
      identity: operator.impersonator ?? operator,
      permission,
    });

    return held ? operator : null;
  }

  /** An install admin holds the platform grant; a caller with no person never does. */
  async #isInstallAdmin(operator: OpsOperator | null): Promise<boolean> {
    return (await this.#operatorOf({ operator, permission: "ops:view" })) !== null;
  }

  /** The checkup's details: an install admin's, or a manager's of the organization asked about. */
  async #readsCheckupDetails({
    organizationId,
    operator,
  }: {
    organizationId: string;
    operator: OpsOperator | null;
  }): Promise<boolean> {
    if (await this.#isInstallAdmin(operator)) return true;
    if (!operator) return false;
    return this.#dependencies.authz.hasPermission({
      userId: operator.id,
      permission: "organization:manage",
      organizationId,
    });
  }

  // -- the operator-only ClickHouse EXPLAIN ----------------------------------

  /**
   * The EXPLAIN route's door: this deployment's operator secret as a bearer.
   * A deployment that set none refuses every call, as one that set it blank does.
   */
  get operatorDoor(): RestIdentity {
    return BearerIdentity.create({
      name: OPS_OPERATOR_DOOR,
      token: this.#dependencies.findOpsApiKey() ?? void 0,
    });
  }

  /** One EXPLAIN, wrapped so it cannot execute, audited by its shape. */
  async explainClickHouseQuery(input: OpsExplainRequest): Promise<OpsExplainAnswer> {
    const built = buildExplainQuery(input.query, input.type);

    if (!built.wrapped || !built.type) {
      return { status: "refused", reason: built.reason ?? "invalid query" };
    }

    const outcome = await this.#dependencies.explain.explain({
      wrappedQuery: built.wrapped,
      type: built.type,
      isProduction: this.#dependencies.isProduction,
      auditFields: redactQueryForAudit(input.query),
    });

    if (outcome.status === "ok") return { status: "ok", type: built.type, rows: outcome.rows };
    // The engine's own prose names cluster internals; the explain service logs it.
    if (outcome.status === "error") return { status: "failed" };

    return outcome;
  }

  /** The operator door's answer, once the secret and the body passed the route. */
  async explainClickHouseRequest(input: { request: OpsExplainRequest }): Promise<OpsDoorAnswer> {
    return toExplainDoorAnswer(await this.explainClickHouseQuery(input.request));
  }

  // -- the process's own readings --------------------------------------------

  listPipelineRegistrations(): OpsPipelineRegistrations {
    return this.#dependencies.pipelines.listRegistrations();
  }

  getEventLogSearchWindow(): OpsEventLogSearchWindow {
    return this.#dependencies.eventLogWindow.read();
  }

  findGrafanaLinkConfig(): OpsGrafanaLinkConfig {
    return this.#dependencies.grafana.findLinkConfig();
  }

  findProductAnalyticsTargets(): ProductAnalyticsTarget[] {
    return this.#dependencies.findProductAnalyticsTargets();
  }

  // -- in-place system migrations --------------------------------------------

  listSystemMigrations(): Promise<OpsMigrationOverview[]> {
    return this.#dependencies.systemMigrations.getOverview();
  }

  listUpgradeTenants(input: OpsUpgradeListTenantsInput): Promise<OpsUpgradeTenantPage> {
    return this.#dependencies.systemMigrations.listTenants(input);
  }

  listMigrationEnrollments(input: { requestedBy: string }): Promise<OpsMigrationEnrollmentListing> {
    return this.#dependencies.systemMigrations.getEnrollments(input);
  }

  searchMigrationOrganizations(input: { query: string }): Promise<OpsMigrationOrganizationMatch[]> {
    return this.#dependencies.systemMigrations.searchOrganizations(input);
  }

  async enrollMigrationTenant(input: {
    organizationId: string;
    migrationName: string;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): Promise<void> {
    const actorUserId = this.#confirmedMigrationActor(input);

    await this.#dependencies.systemMigrations.enroll({
      organizationId: input.organizationId,
      migrationName: input.migrationName,
      actorUserId,
    });
  }

  enrollMigrationCohort(input: {
    migrationName: string;
    sampleSize: number;
    includeEnterprise: boolean;
    includePrivateDataplane: boolean;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): Promise<OpsMigrationCohortResult> {
    const actorUserId = this.#confirmedMigrationActor(input);

    return this.#dependencies.systemMigrations.enrollCohort({
      migrationName: input.migrationName,
      sampleSize: input.sampleSize,
      includeEnterprise: input.includeEnterprise,
      includePrivateDataplane: input.includePrivateDataplane,
      actorUserId,
    });
  }

  withdrawMigrationTenant(input: {
    organizationId: string;
    migrationName: string;
    actorUserId: string;
  }): Promise<void> {
    return this.#dependencies.systemMigrations.withdraw(input);
  }

  runSystemMigrationForOrganization(input: {
    organizationId: string;
    migrationName: string;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): Promise<OpsMigrationTargetedRunResult> {
    const actorUserId = this.#confirmedMigrationActor(input);

    return this.#dependencies.systemMigrations.runForOrganization({
      organizationId: input.organizationId,
      migrationName: input.migrationName,
      actorUserId,
    });
  }

  runSystemMigrationPass(input: { operator: OpsOperator | null }): Promise<void> {
    return this.#dependencies.systemMigrations.startPass({
      actorUserId: this.#actorIdOf(input.operator),
    });
  }

  /** One pass of `ops_system_migrations`, on the worker hosting it; not on {@link OpsApi}. */
  executeSystemMigrationPass(input: { redrive: boolean; due: boolean }): Promise<void> {
    return this.#dependencies.systemMigrations.executePass(input);
  }

  /** The startup convergence's pass, for the tasks process's own task; not on {@link OpsApi}. */
  systemMigrationPass(): SystemMigrationPass {
    return ({ signal }) => this.#dependencies.systemMigrations.runConvergencePass({ signal });
  }

  /** The pass `upgrade` asks a worker for once it finishes; not on {@link OpsApi}. */
  requestSystemMigrationPassAfterUpgrade(): Promise<void> {
    return this.#dependencies.systemMigrations.startPass({ actorUserId: UPGRADE_PASS_REQUESTER });
  }

  /** One requested run of `ops_projection_replay`, on its worker; not on {@link OpsApi}. */
  executeReplay(run: ProjectionReplayRun): Promise<void> {
    return this.#dependencies.ops.replay.executeReplay(run);
  }

  /** Opens the replay's command once `ops_projection_replay` has registered and answered. */
  connectReplay(commands: { requestProjectionReplay: ProjectionReplayRequestSender }): void {
    this.#dependencies.ops.replay.connect(commands.requestProjectionReplay);
  }

  /** Opens the kick's command once `ops_system_migrations` has registered and answered. */
  connectSystemMigrationCommands(commands: {
    requestSystemMigrationPass: SystemMigrationPassRequestSender;
    recordTenantMigrationRolledBack: TenantMigrationRolledBackSender;
  }): void {
    this.#dependencies.systemMigrationPassRequests.connect(commands.requestSystemMigrationPass);
    this.#dependencies.systemMigrationRollbackFacts.connect(
      commands.recordTenantMigrationRolledBack,
    );
  }

  async assertSystemMigrationLegacyWritersDrained(input: {
    migrationName: string;
    tenantId: string;
    minimumWriterGeneration: string;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): Promise<void> {
    this.assertDestructiveOperator(input.operator ?? null, input.confirm);

    await this.#dependencies.systemMigrations.assertLegacyWritersDrained({
      migrationName: input.migrationName,
      tenantId: input.tenantId,
      minimumWriterGeneration: input.minimumWriterGeneration,
      actorUserId: this.#actorIdOf(input.operator),
    });
  }

  /**
   * Pin a migrated or finalized organization back onto its legacy path. Same
   * posture as the blob-store writes: callable without the dialog, and it
   * decides which tables answer an entire organization's permission checks.
   */
  async rollBackSystemMigrationTenant(input: {
    migrationName: string;
    tenantId: string;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): Promise<void> {
    this.assertDestructiveOperator(input.operator ?? null, input.confirm);

    await this.#dependencies.systemMigrations.rollBack({
      migrationName: input.migrationName,
      tenantId: input.tenantId,
      actorUserId: this.#actorIdOf(input.operator),
    });
  }

  /**
   * The confirmation gate the migration itself declares, and the actor the
   * enrollment is attributed to. Which migrations are guarded comes from their
   * own declaration, so this gate and the page asking cannot drift apart.
   */
  #confirmedMigrationActor(input: {
    migrationName: string;
    operator: OpsOperator | null;
    confirm?: string | undefined;
  }): string {
    const guarded = this.#dependencies.systemMigrations.requiresOperatorConfirmation({
      migrationName: input.migrationName,
    });

    if (guarded) this.assertDestructiveOperator(input.operator ?? null, input.confirm);

    return this.#actorIdOf(input.operator);
  }

  /** The opaque id a migration write is attributed to. */
  #actorIdOf(operator: OpsOperator | null): string {
    if (!operator) throw new OpsOperatorSessionRequiredError();

    return operator.id;
  }

  // -- the support inbox -----------------------------------------------------

  async listBugReports(
    input: ListBugReportsInput & { actorUserId: string },
  ): Promise<BugReportListing> {
    this.#refuseWithoutCloudOps();
    await this.#recordBugReportRead({
      actorUserId: input.actorUserId,
      action: "bugReports.getAll",
      // Never the raw search text: contact searches are email addresses, and
      // audit rows outlive the inbox.
      args: {
        page: input.page,
        pageSize: input.pageSize,
        hasSearch: Boolean(input.search),
      },
    });

    return this.#dependencies.inbox.getAll({
      page: input.page,
      pageSize: input.pageSize,
      search: input.search,
    });
  }

  async getBugReport(input: { id: string; actorUserId: string }): Promise<BugReport> {
    this.#refuseWithoutCloudOps();
    await this.#recordBugReportRead({
      actorUserId: input.actorUserId,
      action: "bugReports.getById",
      targetId: input.id,
    });

    const report = await this.#dependencies.inbox.findById({ id: input.id });

    if (!report) throw new NotFoundError("not_found", { resource: "Report", id: input.id });

    return report;
  }

  /**
   * File one report from a customer's coding agent. Unauthenticated on
   * purpose: the reporter may be struggling because setup failed, so a report
   * must never require a working login. A credential only enriches it.
   */
  submitBugReport(input: {
    report: SubmitBugReport;
    callerKey: string;
    linkedProjectId?: string | null;
  }): Promise<{ id: string }> {
    return this.#dependencies.intake.submit({
      input: input.report,
      callerKey: input.callerKey,
      linkedProjectId: input.linkedProjectId ?? null,
    });
  }

  /** The intake door's whole answer, in the bodies released CLI and MCP builds read. */
  async receiveBugReport(input: {
    report: SubmitBugReport;
    callerAddress: string | null;
    linkedProjectId: string | null;
  }): Promise<OpsDoorAnswer> {
    try {
      const { id } = await this.submitBugReport({
        report: input.report,
        callerKey: toCallerKey(input.callerAddress),
        linkedProjectId: input.linkedProjectId,
      });

      return { status: 201, body: { id } };
    } catch (error) {
      if (!HandledError.isHandled(error)) throw error;

      return {
        status: toDoorStatus(error.httpStatus),
        body: { error: error.message, code: error.code },
      };
    }
  }

  /** Screening counts only: callers as hashes, title shapes as fingerprints, no reporter text. */
  summarizeBugReportScreening(input: {
    since: number;
    until: number;
  }): Promise<BugReportScreeningSummary> {
    return this.#dependencies.screening.summarize(input);
  }

  /**
   * Written BEFORE the answer, and awaited: reports carry reporter-submitted
   * transcripts and contact addresses, so who opened one is itself a fact
   * worth keeping.
   */
  async #recordBugReportRead(entry: {
    actorUserId: string;
    action: string;
    args?: RecordAuditLogCommand["args"];
    targetId?: string;
  }): Promise<void> {
    await this.#dependencies.auditLog.record({
      userId: entry.actorUserId,
      action: entry.action,
      ...(entry.args === undefined ? {} : { args: entry.args }),
      targetKind: BUG_REPORT_TARGET_KIND,
      ...(entry.targetId === undefined ? {} : { targetId: entry.targetId }),
    });
  }

  // -- Settings, Checkup and the usage report (specs/self-hosting/checkup) --

  /** The free checks, or "not a self-hosted install" on LangWatch Cloud. */
  async getCheckup({
    organizationId,
    operator,
  }: {
    organizationId: string;
    operator: OpsOperator | null;
  }): Promise<CheckupAnswer> {
    const checkup = this.#checkup;
    if (checkup.isSaas) return { deployment: "saas" };
    const result = await checkup.cheapFor({
      organizationId,
      installAdmin: await this.#readsCheckupDetails({ organizationId, operator }),
      requestedBy: "checkup",
    });
    return { deployment: "self-hosted", ...result };
  }

  async runCheckup({
    organizationId,
    operator,
    requestedBy,
    ...input
  }: {
    organizationId: string;
    operator: OpsOperator | null;
    requestedBy?: string;
  } & ExplicitCheckInput): Promise<CheckupAnswer> {
    const checkup = this.#checkup;
    if (checkup.isSaas) return { deployment: "saas" };
    const result = await checkup.explicitFor({
      ...input,
      organizationId,
      installAdmin: await this.#readsCheckupDetails({ organizationId, operator }),
      requestedBy: requestedBy ?? "checkup",
    });
    return { deployment: "self-hosted", ...result };
  }

  async getUsageReport({
    organizationId,
    operator,
  }: {
    organizationId: string;
    operator: OpsOperator | null;
  }): Promise<UsageReportAnswer> {
    const checkup = this.#checkup;
    if (checkup.isSaas) return { deployment: "saas" };
    const report = await checkup.usageReportFor({
      organizationId,
      installAdmin: await this.#readsCheckupDetails({ organizationId, operator }),
    });
    return { deployment: "self-hosted", ...report };
  }

  async setUsageReportSwitches({
    organizationId: _installWide,
    operator,
    ...switches
  }: {
    organizationId: string;
    operator: OpsOperator | null;
    optionalMetricsOptOut?: boolean;
    hostnameOptOut?: boolean;
  }): Promise<UsageReportAnswer> {
    const checkup = this.#checkup;
    if (checkup.isSaas) return { deployment: "saas" };
    await this.admitOperator(operator, "ops:manage");
    const report = await checkup.setUsageReportSwitches(switches);
    return { deployment: "self-hosted", ...report };
  }

  async getUpgradeDiagnosticsAutoSend({
    organizationId: _installWide,
    operator,
  }: {
    organizationId: string;
    operator: OpsOperator | null;
  }): Promise<UpgradeDiagnosticsAutoSendAnswer> {
    if (this.#checkup.isSaas) return { deployment: "saas" };
    await this.admitOperator(operator, "ops:manage");
    return { deployment: "self-hosted", ...(await this.#upgradeDiagnostics.getAutoSend()) };
  }

  async setUpgradeDiagnosticsAutoSend({
    organizationId: _installWide,
    operator,
    enabled,
  }: {
    organizationId: string;
    operator: OpsOperator | null;
    enabled: boolean;
  }): Promise<UpgradeDiagnosticsAutoSendAnswer> {
    if (this.#checkup.isSaas) return { deployment: "saas" };
    await this.admitOperator(operator, "ops:manage");
    const autoSend = await this.#upgradeDiagnostics.setAutoSend({ enabled });
    return { deployment: "self-hosted", ...autoSend };
  }

  /** A project key has no person behind it, so it reads its organization's verdicts only. */
  getUpgradeStatus(): Promise<OpsUpgradeStatus> {
    return this.#dependencies.upgrades.getStatus();
  }

  getUpgradeAttentionNotice(): Promise<OpsUpgradeAttentionNotice> {
    return this.#dependencies.upgrades.getAttentionNotice();
  }

  listUpgradeReleases(): Promise<OpsUpgradeReleasePage> {
    return this.#dependencies.upgrades.listReleases();
  }

  listUpgradeSteps(input: OpsUpgradeListStepsInput): Promise<OpsUpgradeStepPage> {
    return this.#dependencies.upgrades.listSteps(input);
  }

  getUpgradeStep(input: OpsUpgradeIdInput): Promise<OpsUpgradeStepDetail> {
    return this.#dependencies.upgrades.getStep(input);
  }

  listUpgradeRuns(input: OpsUpgradeListRunsInput): Promise<OpsUpgradeRunPage> {
    return this.#dependencies.upgrades.listRuns(input);
  }

  getUpgradeRun(input: OpsUpgradeIdInput): Promise<OpsUpgradeRun> {
    return this.#dependencies.upgrades.getRun(input);
  }

  listUpgradeTargets(): Promise<OpsUpgradeTargetSummary[]> {
    return this.#dependencies.upgrades.listTargets();
  }

  findServingProcesses(): Promise<OpsServingProcess[]> {
    return this.#dependencies.upgrades.findServingProcesses();
  }

  retryUpgradeStep(input: OpsUpgradeIdInput): Promise<OpsUpgradeStepDetail> {
    return this.#dependencies.upgrades.retryStep(input);
  }

  getUpgradeStepDiagnostics(input: OpsUpgradeIdInput): Promise<UpgradeDiagnosticsBundle> {
    return this.#upgradeDiagnostics.getBundle(input);
  }

  getUpgradeDiagnosticsAvailability(): Promise<OpsUpgradeDiagnosticsAvailability> {
    return this.#upgradeDiagnostics.getAvailability();
  }

  sendUpgradeStepDiagnostics(
    input: OpsUpgradeSendDiagnosticsInput,
  ): Promise<OpsUpgradeDiagnosticsReceipt> {
    return this.#upgradeDiagnostics.sendReviewed({ bundle: input.bundle });
  }

  async getProjectCheckup({ projectId }: { projectId: string }): Promise<ProjectCheckupReport> {
    const checkup = this.#checkup;
    if (checkup.isSaas) throw new CheckupNotSelfHostedError();
    const organizationId = await this.#dependencies.projects.getOrganizationId(projectId);
    const reader = { organizationId, installAdmin: false };
    const [result, usageReport] = await Promise.all([
      checkup.cheapFor({ ...reader, requestedBy: "checkup" }),
      checkup.usageReportFor(reader),
    ]);
    return { ...result, usageReport };
  }

  async runProjectCheckup({
    projectId,
    ...input
  }: { projectId: string } & ExplicitCheckInput): Promise<CheckupResult> {
    const checkup = this.#checkup;
    if (checkup.isSaas) throw new CheckupNotSelfHostedError();
    const organizationId = await this.#dependencies.projects.getOrganizationId(projectId);
    return checkup.explicitFor({
      ...input,
      organizationId,
      installAdmin: false,
      requestedBy: "checkup",
    });
  }

  // -- platform operators (ARCHITECTURE.md, "Platform operators are a grant") ----

  async listPlatformOperators(): Promise<OpsPlatformOperator[]> {
    return this.#platformOperators().list();
  }

  async grantPlatformOperator(input: {
    email: string;
    operator: OpsOperator | null;
  }): Promise<OpsPlatformOperator> {
    return this.#platformOperators().grant(input);
  }

  async revokePlatformOperator(input: {
    grantId: string;
    operator: OpsOperator | null;
  }): Promise<void> {
    await this.#platformOperators().revoke(input);
  }

  /** The `grant-platform-operator` task's one call, as the system. */
  grantPlatformOperatorAsSystem(input: { email: string }): Promise<OpsPlatformOperator> {
    return this.#platformOperators().grantAsSystem(input);
  }

  /** One attempt of `ops_platform_operator_seed`: decides and records; waiting records nothing. */
  seedPlatformOperators(): Promise<PlatformOperatorSeedOutcome> {
    const { operatorSeed } = this.#dependencies;
    if (!operatorSeed) throw new OpsCapabilityUnavailableError("the platform-operator seed");
    return this.#platformOperators().seedOnce(operatorSeed);
  }

  /**
   * Step `ops:seed-platform-operators`: ADMIN_EMAILS's verified users, while nobody holds it; with
   * no email configured an unverified one only as the install's first-created account.
   */
  seedPlatformOperatorsFromAdminEmails({ dryRun }: { dryRun: boolean }): Promise<number> {
    const { operatorSeed } = this.#dependencies;
    if (!operatorSeed) throw new OpsCapabilityUnavailableError("the platform-operator seed");
    return this.#platformOperators().seedFromAdminEmails({ settings: operatorSeed, dryRun });
  }

  /** user's created fact: a self-hosted install's first user is recorded as the seed's decision. */
  grantFirstUserPlatformOperator(input: { userId: string; backfilled: boolean }): Promise<boolean> {
    const { operatorSeed } = this.#dependencies;
    if (!operatorSeed) throw new OpsCapabilityUnavailableError("the platform-operator seed");
    return this.#platformOperators().grantFirstUser({ ...input, settings: operatorSeed });
  }

  /** The grants `ops_platform_operator_seed`'s recorded decision asks for, as the system. */
  grantSeededPlatformOperators(decision: {
    via: "admin-emails" | "sole-organization-admin" | "first-user" | "none";
    userIds: string[];
  }): Promise<void> {
    return this.#platformOperators().grantSeeded(decision);
  }

  /** Binds `ops_platform_operator_seed`'s record command once the pipeline registers. */
  connectPlatformOperatorSeedCommands(commands: {
    recordPlatformOperatorSeed: {
      send(input: {
        tenantId: string;
        occurredAt: number;
        via: "admin-emails" | "sole-organization-admin" | "first-user" | "none";
        userIds: string[];
      }): Promise<unknown>;
    };
  }): void {
    this.#dependencies.platformOperators?.connectSeedRecorder({
      record: async ({ via, userIds }) => {
        await commands.recordPlatformOperatorSeed.send({
          tenantId: PLATFORM_OPERATOR_SEED_TENANT_ID,
          occurredAt: nowInstant().epochMilliseconds,
          via,
          userIds: [...userIds],
        });
      },
    });
  }

  plusAddressDomainOptions({
    actor,
    ...decision
  }: OpsPlusAddressDomainCaller &
    PlusAddressDomainDecision): Promise<OpsPlusAddressDomainCeremony> {
    return this.#plusAddressDomainSigning().options({
      operatorUserId: ownOperatorOf({ actor }),
      decision,
    });
  }

  decidePlusAddressDomains({
    actor,
    issuedAtMs,
    nonce,
    assertion,
    ...decision
  }: OpsPlusAddressDomainCaller &
    OpsPlusAddressDomainSignedDecision): Promise<PlusAddressDomainsChanged> {
    return this.#plusAddressDomainSigning().decide({
      operatorUserId: ownOperatorOf({ actor }),
      decision,
      issuedAtMs,
      nonce,
      assertion,
    });
  }

  #plusAddressDomainSigning(): PlusAddressDomainSigningService {
    const { plusAddressDomainSigning } = this.#dependencies;
    if (!plusAddressDomainSigning) {
      throw new OpsCapabilityUnavailableError("the plus-address allowlist");
    }
    return plusAddressDomainSigning;
  }

  #platformOperators(): PlatformOperatorsService {
    const { platformOperators } = this.#dependencies;
    if (!platformOperators) throw new OpsCapabilityUnavailableError("platform operators");
    return platformOperators;
  }

  /** The daily report's one send for `ops_usage_report`; never throws for a refusal. */
  sendUsageReport(): Promise<string> {
    return this.#checkup.usageReports.send();
  }

  /** One tick of `ops_anomaly_detection`: surfaces and clears the tenants' rate anomalies. */
  detectAnomalies(): Promise<AnomalyDetectionTickResult> {
    const { anomalies } = this.#dependencies;
    if (!anomalies) throw new OpsCapabilityUnavailableError("anomaly detection");
    return anomalies.tick();
  }

  /** Emails this installation's platform operators what went wrong with an upgrade. */
  async checkUpgradeAlerts(input: { since: number; until: number }): Promise<void> {
    const { upgradeAlerts } = this.#dependencies;
    if (!upgradeAlerts) throw new OpsCapabilityUnavailableError("upgrade alerts");
    await upgradeAlerts.check(input);
  }

  /**
   * One pass of `ops_storage_stats`: measures every endpoint and saves the readings, then
   * counts the process-manager fleet and shares those counts for the pm_* gauges.
   */
  async measureStorage(): Promise<void> {
    const { storageStats, processFleet } = this.#dependencies;
    if (!storageStats) throw new OpsCapabilityUnavailableError("storage stats");
    await storageStats.collect();
    await processFleet?.collect();
  }

  /** The last seat sharing check, Cloud admin only; empty before the first one. */
  async findSeatSharingChecks(): Promise<SeatSharingCheck[]> {
    this.#refuseWithoutCloudOps();
    return this.#seatSharing.findLast();
  }

  /** One pass of `ops_seat_sharing`; a deployment without Cloud admin checks nothing. */
  async runSeatSharingCheck(): Promise<void> {
    if (!this.#dependencies.cloudOps) return;
    await this.#seatSharing.run();
  }

  get #seatSharing(): SeatSharingCheckService {
    const { seatSharing } = this.#dependencies;
    if (!seatSharing) throw new OpsCapabilityUnavailableError("the seat sharing check");
    return seatSharing;
  }

  /** One pass of `ops_model_shutdown_mail`: the emails a model shutdown is due for today. */
  async sendModelShutdownMails(): Promise<void> {
    await this.#modelShutdownMail.sendDue();
  }

  async findModelShutdownOrganizations(input: {
    shutdownDate: string;
  }): Promise<ModelShutdownOrganizations> {
    return this.#modelShutdownMail.findOrganizations(input);
  }

  async findModelShutdownMailRecipients(input: {
    shutdownDate: string;
    organizationIds: readonly string[];
  }): Promise<ModelShutdownMailRecipients> {
    return this.#modelShutdownMail.findRecipients(input);
  }

  get #modelShutdownMail(): ModelShutdownMailService {
    const { modelShutdownMail } = this.#dependencies;
    if (!modelShutdownMail) throw new OpsCapabilityUnavailableError("the model shutdown email");
    return modelShutdownMail;
  }

  /** Deletes the queue groups stranded long enough that no dispatch still holds them. */
  reapStrandedQueueGroups(
    input: ReapStrandedQueueGroupsInput,
  ): Promise<OpsQueueReapedStrandedGroups> {
    const audited = input.requestedBy !== GROUP_QUEUE_REAPER_PIPELINE_NAME;
    return this.#dependencies.groupQueueReaper.reap({ ...input, audited });
  }

  get #upgradeDiagnostics(): UpgradeDiagnosticsService {
    const { upgradeDiagnostics } = this.#dependencies;
    if (!upgradeDiagnostics) throw new OpsCapabilityUnavailableError("upgrade diagnostics");
    return upgradeDiagnostics;
  }

  get #signUpHealth(): SignUpHealthService {
    const { signUpHealth } = this.#dependencies;
    if (!signUpHealth) throw new OpsCapabilityUnavailableError("the sign-up health reading");
    return signUpHealth;
  }

  /** Cloud admin is ops's own cloud-ops capability: without it, it answers as not found (§3.5). */
  #refuseWithoutCloudOps(): void {
    if (!this.#dependencies.cloudOps) throw new AdminSurfaceHiddenError();
  }

  get #checkup(): OpsCheckupService {
    const { checkup } = this.#dependencies;
    if (!checkup) throw new OpsCapabilityUnavailableError("the checkup");
    return checkup;
  }

  /** Writes reach explicit registry entries and nothing else. */
  private requireRegisteredFlag(key: string): void {
    if (listFeatureFlags().some((flag) => flag.key === key)) return;
    throw new OpsUnknownFeatureFlagError(key);
  }
}

/** External alert delivery for a newly surfaced hard-tier anomaly. */
export interface AnomalyHardTierAlert {
  notify(anomaly: Anomaly): Promise<void>;
}

/**
 * The live pipeline surface the ops explorers read: a package may not reach
 * `getApp().eventSourcing.definitions` (a process global), so this is the
 * adapter seam over the definitions the composition already holds.
 */
export interface OpsProjectionMetadata {
  projectionName: string;
  pipelineName: string;
  aggregateType: string;
  source: "pipeline" | "global";
  pauseKey: string;
  kind: "fold" | "map" | "state";
}

export interface OpsProcessManagerMetadata {
  processName: string;
  pipelineName: string;
  aggregateType: string;
  /** Event types that drive the machine's transitions. */
  eventTypes: readonly string[];
  /**
   * Intent types the machine can emit — its cross-aggregate commands,
   * dispatched through the transactional outbox.
   */
  intentTypes: string[];
  /**
   * True for a fixed-interval singleton (one instance, project `__global__`);
   * false for a per-aggregate machine keyed by aggregate id.
   */
  scheduled: boolean;
  /** Fixed wake interval in ms for a scheduled singleton, else null. */
  everyMs: number | null;
  /** True when the machine computes its own wake-ups from within `evolve`. */
  hasWake: boolean;
}

/** One fold's init and apply, typed over the state it folds. */
export interface OpsDejaViewFold<State> {
  init(): State;
  apply(state: State, event: Event): State;
}

export interface OpsDejaViewProjection {
  projectionName: string;
  eventTypes: readonly string[];
  /** Hands the fold to `use` under its own state type, which never leaves the call. */
  replay<R>(use: <State>(fold: OpsDejaViewFold<State>) => R): R;
}

export interface OpsEventingIntrospection {
  /** Every fold, map and state projection mounted across the pipelines. */
  projections(): OpsProjectionMetadata[];

  /** The process-manager state machines mounted across the pipelines. */
  processManagers(): OpsProcessManagerMetadata[];

  /**
   * The fold projections a DejaView replay can re-run in memory, carrying
   * their `init`/`apply` so the explorer can rebuild state without a store.
   */
  dejaViewProjections(): OpsDejaViewProjection[];
}

/**
 * Where one organization's data lives. The routing places an organization-rooted append on its own
 * instance.
 */
export type OrganizationDataplane =
  | Readonly<{ kind: "shared" }>
  | Readonly<{ kind: "private"; endpoint: string }>;

export interface OrganizationDataplaneResolver {
  /**
   * Synchronous: the routing table is an environment fact read once at boot,
   * so a pass that asks per organization must not pay a round trip for it.
   */
  dataplaneFor(organizationId: string): OrganizationDataplane;
}

/** A queued payload read back for display, or one this decoder cannot read. */
export type QueuePayloadDecoding =
  | { kind: "decoded"; data: Record<string, unknown> }
  | { kind: "undecodable" };

export interface QueuePayloadDecoder {
  decode(input: { queueName: string; value: string }): Promise<QueuePayloadDecoding>;
}

/**
 * One replay run's engine, built fresh per run: its own Redis connection, its
 * own ClickHouse readers and the projections it can rebuild.
 */
export interface OpsReplayRuntime {
  service: EventingReplayService;
  projections: RegisteredFoldProjection[];
  mapProjections: RegisteredMapProjection[];
  /**
   * Discovered Postgres operational state projections, carrying their
   * definition and store for a paused, from-init canonical rebuild.
   */
  stateProjections: RegisteredStateProjection[];
  close: () => Promise<void>;
}

/**
 * Builds the runtime a replay run drives. `create` throws when the deployment cannot serve a replay
 * (no Redis, no ClickHouse route).
 */
export interface OpsReplayRuntimeFactory {
  create(): OpsReplayRuntime;
}

/** The writer's queue reads over the queue service alone, for a process with no Postgres. */
class QueueOpsMetricsSource extends OpsQueueMetricsSourceRepository {
  constructor(private readonly queues: QueueService) {
    super();
  }

  discoverQueueNames(): Promise<string[]> {
    return this.queues.discoverQueueNames();
  }

  scanQueues(input: { queueNames: string[] }): Promise<QueueInfo[]> {
    return this.queues.scanQueues(input);
  }

  reconcileQueuePending(input: { queueName: string }): Promise<OpsQueueReconcileOutcome> {
    return this.queues.reconcilePending(input);
  }

  readQueuePendingDrift(input: { queueNames: string[] }): Promise<number> {
    return this.queues.readPublishedPendingDrift(input);
  }

  getBlockedQueueSummary(): Promise<OpsBlockedSummary> {
    return this.queues.getBlockedSummary();
  }

  listParkedQueueTenants(input: {
    queueNames: string[];
    maxTenants: number;
  }): Promise<OpsParkedTenantsPage> {
    return this.queues.listParkedTenants(input);
  }
}

/** The one endpoint storage stats measure: the shared ClickHouse, as main's worker did. */
function sharedStorageStatsInstance(storage: StorageFootprintRepository): StorageStatsInstance {
  return { target: "shared", storage };
}

/**
 * Every serving role, lease-elected across the fleet (ADR-090); stopped before the stores close,
 * so the lease is handed back rather than left to lapse.
 */
function ownQueueMetricsWriter({
  logger,
  resources,
  repositories,
  input,
}: {
  logger: Logger;
  resources: ResourceOwnership;
  repositories: OpsRepositories;
  input: { featureFlags: Pick<FeatureFlagApi, "isEnabled"> | undefined };
}): void {
  const queueMetricsWriter = OpsMetricsCollectorService.create({
    metrics: repositories.metrics,
    ops: new QueueOpsMetricsSource(QueueService.create({ repo: repositories.queues })),
    rateTracker: repositories.rateTracker,
    featureFlags: input.featureFlags,
    snapshots: DefaultOpsSnapshotService.create(repositories.snapshots),
  });
  resources.ownService({
    name: "ops queue-metrics writer",
    start: () => {
      queueMetricsWriter.start().catch((error: unknown) => {
        logger.error({ error }, "failed to start the ops queue-metrics writer");
      });
    },
    stop: () => queueMetricsWriter.stop(),
  });
}

function oldWritersOf(ledger: OpsRepositories["upgradeLedger"]): OldWritersGoneService {
  return OldWritersGoneService.create({
    ledger,
    staleAfterMs: SERVING_ROSTER_TIMING.staleAfterMs,
    graceMs: SERVING_ROSTER_PRE_ROSTER_GRACE_MS,
  });
}

/** Builds the {@link OpsAppInfrastructure} `OpsModule.create` composes over. */
function buildOpsInfrastructure(input: {
  bugReportNotifier: BugReportNotifier;
  logger: Logger;
  config: OpsServerConfig;
  resources: ResourceOwnership;
  repositories: OpsRepositories;
  featureFlags: Pick<FeatureFlagApi, "isEnabled"> | undefined;
  cloudOps: boolean;
  /** The kernel's feed (S6-FEED); ops keeps only the tenant steps. */
  declaredMigrationSteps: (() => readonly unknown[]) | undefined;
  runListedWork: SystemMigrationRunnerDeps["runListedWork"];
  /** Only the worker binds the pm_* gauges, so api and tasks pods never read the fleet counts. */
  reportsFleetGauges: boolean;
  /** The serving roles scan the queues for the dashboard; a tasks pass runs once and exits. */
  collectsQueueMetrics: boolean;
  /** The one fleet service: ops_storage_stats collects through it, the gauges read it. */
  processFleet: ProcessFleetCollectionService;
}): OpsAppInfrastructure {
  const { logger, config, resources, repositories } = input;
  const introspection = EventingIntrospectionService.create(() =>
    repositories.pipelineDefinitions.findAll(),
  );

  const snapshots = DefaultOpsSnapshotService.create(repositories.snapshots);
  // Polling starts here rather than on first read: the dashboard, the badge and
  // the live stream all read the last artifact this process pulled.
  snapshots.start().catch((error: unknown) => {
    logger.error({ error }, "failed to start the ops snapshot reader");
  });
  resources.own("api ops snapshot reader", () => snapshots.stop());

  if (input.collectsQueueMetrics) ownQueueMetricsWriter({ logger, resources, repositories, input });

  // pm_instances / pm_outbox_* report nothing until a source is bound. The source reads the
  // counts `ops_storage_stats` shares, never the tables, and refuses them once stale.
  if (input.reportsFleetGauges) {
    const { processFleet } = input;
    bindProcessFleetMetricsSource(() => processFleet.currentReadings());
    resources.own("process fleet metrics source", () => unbindProcessFleetMetricsSource());
  }

  const explainRuntime = OpsClickHouseRuntime.create({
    url: config.clickhouseOpsUrl,
    passwordFile: config.clickhouseOpsPasswordFile,
    buildTime: false,
  });
  resources.own("api ops explain client", () => explainRuntime.close());

  return {
    createCapability: (dependencies: OpsAppDependencies): OpsCapability => {
      return OpsOperations.create({
        authz: dependencies.authz,
        operatorAddressesFixed: grantsAreStaffOnly({
          cloud: config.isSaas || input.cloudOps,
          isLocalDevelopment: config.nodeEnvironment === "development",
        }),
        repositories,
        // Where an organization's connection decides its sign-in, editing
        // the legacy `ssoDomain`/`ssoProvider` strings changes nothing a
        // person experiences, so the admin console refuses rather than accepting
        // a no-op. Asked of identity per organization (ADR-117 §5).
        ssoRouting: organizationSsoRouting(dependencies.identity),
        audit: AdminAuditService.create({ auditLog: dependencies.auditLog }),
        sessions: dependencies.auth,
        memberships: dependencies.organizations,
        auditLog: dependencies.auditLog,
        users: dependencies.users,
        accounts: dependencies.auth,
        shares: dependencies.shares,
        billing: dependencies.billing,
        retention: dependencies.retention,
        scheduler: {
          schedules: dependencies.automations,
          projects: dependencies.projects,
          insights: dependencies.insights,
        },
        explorers: {
          eventExplorer: EventExplorerService.create({
            repo: repositories.events,
            introspection,
          }) satisfies OpsEventExplorer,
          managerExplorer: ManagerExplorerService.create({
            store: repositories.processStore,
            fleet: repositories.processFleet,
            audit: ProcessAuditService.create({ auditLog: dependencies.auditLog }),
            introspection,
          }) satisfies OpsProcessExplorer,
          // Every role reads, cancels and starts; only the worker hosting
          // `ops_projection_replay` builds a runtime and executes.
          replay: ReplayService.create({
            repo: repositories.replay,
            runtimeFactory: {
              create: () =>
                repositories.replayRuntimes.create({
                  retention: ReplayRetentionService.create(dependencies.retention),
                  claimsIndexReady: () =>
                    QueueClaimsIndexReadinessService.create({
                      ledger: repositories.upgradeLedger,
                      staleAfterMs: SERVING_ROSTER_TIMING.staleAfterMs,
                    }).isReady(),
                }),
            },
          }),
          // Read-only here: the worker holds the lease and writes the
          // artifact; a second writer would publish a second answer.
          snapshots,
        },
      }).build();
    },
    eventingIntrospection: introspection,
    pipelines: introspection,
    // The window the event-log search really uses; the hot-tier TTL is not
    // configured on this process, so the cold-tier note stays off.
    eventLogWindow: {
      read: () => ({
        searchLookbackDays: EVENT_LOG_SEARCH_LOOKBACK_MS / (24 * 60 * 60 * 1000),
        hotTierDays: null,
        hotTierEnvVar: null,
      }),
    },
    grafana: { findLinkConfig: () => grafanaLinkConfigOf(config.grafana) },
    createSystemMigrations: ({ dependencies, passRequests, rollbackFacts }) =>
      SystemMigrationPassService.runner({
        rollbackFacts,
        repositories,
        isSaaS: () => config.isSaas,
        routes: () => repositories.clickhouseRoutes.findPrivateRoutes(),
        dependencies,
        passRequests,
        ...(input.runListedWork ? { runListedWork: input.runListedWork } : {}),
        legacyMirror: SystemMigrationLegacyMirrorService.create({
          legacy: repositories.migrationState,
          moves: MOVED_TO_OWNERS,
        }),
        declared: {
          steps: () => (input.declaredMigrationSteps?.() ?? []).filter(isTenantMigrationStep),
          state: repositories.tenantStepState,
          settle: TenantStepSettleService.create({
            state: repositories.tenantStepState,
            ledger: repositories.tenantStepLedger,
          }),
          oldWritersGoneFor: (step) => oldWritersOf(repositories.upgradeLedger).isGoneFor(step),
          oldWritersStateFor: (step) => oldWritersOf(repositories.upgradeLedger).stateFor(step),
        },
      }),
    bugReportNotifier: input.bugReportNotifier,
    explainClients: explainRuntime,
    findOpsApiKey: () => config.apiKey ?? null,
    findProductAnalyticsTargets: () => {
      const { key, host } = config.productAnalytics;
      return key ? [{ key, ...(host ? { host } : {}) }] : [];
    },
    isProduction: config.nodeEnvironment === "production",
    cloudOps: input.cloudOps,
    // Cloud never bootstraps: staff are seeded at cutover with the recovery task.
    operatorSeed: { adminEmails: config.adminEmails, cloud: config.isSaas || input.cloudOps },
  };
}

/** Which route decides one organization's sign-in, asked of identity: one
 *  holding a connection is routed by it, one holding none is still routed by
 *  its legacy strings, and no installation-wide switch changes both. */
function organizationSsoRouting(identity: OpsAppDependencies["identity"]): OrganizationSsoRouting {
  return {
    connectionDecides: async ({ organizationId }) =>
      (await identity.ssoConnectionReads().findForOrganization({ organizationId })).length > 0,
  };
}

interface OpsOperationsOptions {
  authz: AdminAccessServiceOptions["authz"];
  /** Where only staff may operate, the Back office never changes an operator's address. */
  operatorAddressesFixed: boolean;
  /** The stores the operations read and edit, as the registry built them. */
  repositories: Pick<
    OpsRepositories,
    "instanceAdmin" | "impersonation" | "queues" | "blobStore" | "anomalyState"
  >;
  audit: AdminAuditSink;
  /** Auth's session claims, which an impersonation starts, reads and stops. */
  sessions: ImpersonationSessions;
  /** The organizations an impersonated person belongs to, each audited on start. */
  memberships: ImpersonationMemberships;
  /** The shared audit log every operator act is recorded on. */
  auditLog: AuditLogApi;
  access?: AdminAccess | undefined;
  now?: (() => Instant) | undefined;
  users: UserApi;
  accounts: InstanceAdminAccounts;
  shares: InstanceAdminShares;
  /** Billing's one-live-plan rule; absent where nothing edits a subscription. */
  billing?: AdminSubscriptionRule | undefined;
  /** What a Growth plan set active by hand keeps; absent where nothing edits a subscription. */
  retention?: AdminGrowthRetention | undefined;
  /** Whether one organization's own connection decides its sign-in. */
  ssoRouting?: OrganizationSsoRouting | undefined;
  scheduler: {
    schedules: OpsAppDependencies["automations"];
    projects: ProjectApi;
    insights: OpsAppDependencies["insights"];
  };
  /** The explorers, the replay runner and the snapshot reader the capability carries. */
  explorers: OpsExplorers;
}

/**
 * The operations half of the application, built from the repositories and the
 * connections the process hands it. Not a persistence adapter: the backend
 * choice is the registry's, and this is where the services are composed.
 */
export class OpsOperations {
  private constructor(private readonly options: OpsOperationsOptions) {}

  static create(options: OpsOperationsOptions): OpsOperations {
    return new OpsOperations(options);
  }

  build(): OpsCapability {
    const access =
      this.options.access ??
      AdminAccessService.create({ authz: this.options.authz, users: this.options.users });
    const { repositories } = this.options;
    const queues = QueueService.create({
      repo: repositories.queues,
      audit: QueueAuditService.create({ auditLog: this.options.auditLog }),
    });

    return OpsService.create({
      access,
      instanceAdmin: InstanceAdminService.create({
        repository: repositories.instanceAdmin,
        users: this.options.users,
        accounts: this.options.accounts,
        operators: access,
        audit: this.options.audit,
        projects: this.options.scheduler.projects,
        shares: this.options.shares,
        billing: this.options.billing,
        retention: this.options.retention,
        ssoRouting: this.options.ssoRouting,
        operatorAddressesFixed: this.options.operatorAddressesFixed,
      }),
      blobStore: BlobStoreService.create(repositories.blobStore),
      impersonation: ImpersonationService.create({
        repository: repositories.impersonation,
        sessions: this.options.sessions,
        memberships: this.options.memberships,
        access,
        audit: this.options.audit,
        now: this.options.now,
      }),
      scheduler: SchedulerOpsService.create({
        schedules: this.options.scheduler.schedules,
        projects: this.options.scheduler.projects,
        audit: SchedulerAuditService.create({
          auditLog: this.options.auditLog,
          users: this.options.users,
        }),
      }),
      insightSchedules: InsightScheduleOpsService.create({
        insights: this.options.scheduler.insights,
        projects: this.options.scheduler.projects,
        users: this.options.users,
      }),
      anomalyState: repositories.anomalyState,
      queues,
      claimsFill: QueueTenantClaimsFillService.create({ repository: repositories.queues }),
      explorers: this.options.explorers,
    });
  }
}
