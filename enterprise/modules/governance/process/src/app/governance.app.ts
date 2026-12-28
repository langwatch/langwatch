// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { AgentApi } from "@langwatch/agent-contract";
import { OrganizationInvalidCredentialsError } from "@langwatch/api";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { CliTokenIdentity } from "@langwatch/api/rest";
import { AuditLogApi, type AuditLogIntent } from "@langwatch/audit-log-contract";
import { AuthApi, type BrowserSessionInventoryEntry } from "@langwatch/auth-contract";
/**
 * The governance feature's application: what all three of its doors call.
 *
 * Governance answers over two transports today — a project-scoped REST family
 * (ingestion templates) and two tRPC surfaces (personal virtual keys, routing
 * policies) — and before this each door declared its own private bag. One object now holds
 * the union, so a rule written here is the rule every door gets.
 *
 * What lives here as a method is what a door would otherwise have to know:
 *
 *   - resolving a project's organization, which the REST family did seven
 *     times inline;
 *   - attributing a write to its caller, including the `svc_<projectId>`
 *     fallback a legacy project token gets — four copies of one rule;
 *   - turning the Governance contract's plain domain errors into handled ones
 *     with stable codes, so no transport constructs a transport error.
 *
 * A caller arrives as an argument, never read from a session or a request.
 * That is what lets one operation serve a browser session, an API key and the
 * CLI without knowing which it is serving.
 */
import {
  type AuthzPermission,
  ImpersonationCannotMintCredentialError,
} from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { EnterpriseGatewayApi } from "@langwatch/enterprise-gateway-contract";
import {
  type SecurityLakeConnectionTest,
  type SecurityLakeConnectionTestInput,
  type SecurityLakeSource,
  type SecurityLakeSourceCreateInput,
  type SecurityLakeCallers,
  type SecurityLakeSourceHealth,
  type SecurityLakeSourceUpdateInput,
  type CliBootstrapResult,
  type Department,
  type DepartmentAssignments,
  type GovernanceBudgetOverviewForUser,
  type RecordWorkspaceViewResult,
  type RecordWorkspaceViewInput,
  type QuarantineFillStats,
  type QuarantineFillInput,
  type GovernanceOcsfExportPage,
  type GovernanceOcsfExportInput,
  type GovernanceSetupState,
  getStarterTemplate,
  type IngestionSourceCreateInput,
  type IngestionSourceDto,
  type IngestionSourceUpdateInput,
  isOttlEnabledSourceType,
  OTTL_ENABLED_SOURCE_TYPES,
  type OttlStarterTemplate,
  type PersonaResolution,
  type GovernanceOttlGateway,
  type OttlValidationResult,
  type GovernanceCallSurface,
  type IssuedIngestionKey,
  type PersonalIngestionKeyListing,
  type PersonalIngestionKeyMint,
  type RotatedIngestionKey,
  type GovernanceCliBudgetStatusAnswer,
  type GovernanceCliBootstrapAnswer,
  type GovernanceCliBudgetOverviewAnswer,
  type GovernanceCliPersonalProjectAnswer,
  type GovernanceCliVirtualKeyAnswer,
  type GovernanceCliIngestionSourcesAnswer,
  type GovernanceCliIngestionSourceEventsAnswer,
  type GovernanceCliIngestionSourceHealthAnswer,
  type GovernanceCliGovernanceStatusAnswer,
  type GovernanceCliIngestionTemplatesAnswer,
  type GovernanceCliIngestionKeyAnswer,
  type GovernanceCliIngestionKeysAnswer,
  type GovernanceCliIngestionKeyStateAnswer,
  type GovernanceCliKeyLookupRequest,
  type GovernanceCliRawRequest,
  type GovernanceCliRequest,
  type GovernanceCliSourceEventsRequest,
  type GovernanceCliSourceRequest,
  type GovernanceCliSourcesRequest,
  type GovernanceIngestOtlpInput,
  type GovernanceIngestResponse,
  type GovernanceIngestWebhookInput,
  type GovernanceProjectCaller,
  GovernanceRestApi,
  type AgentKillSwitchSummary,
  type AgentStopCaller,
  type AgentStopPlan,
  type AgentStopSeverity,
  type AgentStopStatus,
  type AgentStopTarget,
  type AgentStopPage,
  type AgentStopView,
  type AwsConnectionInput,
  type AwsConnectionView,
  type IngestionTemplate,
  type AiToolEntry,
  type AiToolMemberInput,
  type AiToolOrganizationInput,
  type AiToolProviderOption,
  type AiToolStarterTileChoice,
  type CreateAiToolEntryInput,
  type FindAiToolEntryInput,
  type ReorderAiToolEntriesInput,
  type SeedAiToolStarterPackInput,
  type UpdateAiToolEntryInput,
  type CliSessionCard,
  type GovernanceCaller,
  type GovernanceConfig,
  governanceConfig,
  governanceGatewayBaseUrl,
  type CliSessionRevocation,
  type CliUserInput,
  type RevokeCliSessionInput,
  type AnomalyRule,
  type ActivityEventDetailRow,
  type ActivityMonitorPagedWindowQuery,
  type ActivityMonitorSummary,
  type ActivityMonitorWindowQuery,
  type IngestionSourceHealthRow,
  type RecentAnomalyRow,
  type SourceHealthMetrics,
  type SpendByDepartmentRow,
  type SpendByTeamRow,
  type SpendByUserRow,
  type SpendOverTimeGroupBy,
  type SpendOverTimeResult,
  type CreateAnomalyRuleInput,
  type UpdateAnomalyRuleInput,
  type ArchiveIngestionTemplateInput,
  type CloneIngestionTemplateInput,
  type CreateIngestionTemplateInput,
  type UpdateIngestionTemplateOttlInput,
  type GovernanceActorWorkspaceLookup,
  type MePersonalCredential,
  type MeUsage,
  type PersonalUsageQueryInput,
  type PersonalUsageRollup,
  type PersonalUsageWindow,
  governanceSecrets,
  AgentListingUnavailableError,
  type AgentListingRequestResult,
  type AgentSyncSourceListing,
  type IdentityMatchConfirmed,
  type IdentityMatchRun,
  type OrganizationSessionPolicyShape,
  type GovernanceAgentRow,
  type GovernanceReader,
  type AgentRegistryEntry,
  type AgentRegistryEventPage,
  type AgentRegistryPage,
  type AgentRegistryPosture,
  type AgentRegistrySettings,
  type AgentRegistryStatus,
  type ArdManifest,
  type ArdSearchRequest,
  type ArdSearchResponse,
  type GovernanceCostDayRecords,
  type GovernanceCostModelBreakdown,
  type GovernanceCostPeriodRecordsInput,
  type GovernanceCostProviderDayBreakdown,
  type GovernanceCostSummary,
  type GovernanceCostWindowInput,
  type GovernanceSpenderBreakdown,
  type PeopleScreenPerson,
  type PeopleScreenSuggestion,
  type SessionCeilingApplied,
  type GovernanceMcpSessionTools,
  type TestAgentListingInput,
  type TestAgentListingResult,
  type OcsfEventsPage,
  type OcsfExportWindow,
  type OcsfIngestRequest,
  type OcsfIngestResponse,
} from "@langwatch/enterprise-governance-contract";
import { ScimApi } from "@langwatch/enterprise-scim-contract";
import {
  isEnterpriseTier,
  EntitlementApi,
  type EntitlementOperator,
} from "@langwatch/entitlement-contract";
import type {
  EventingCommands,
  EventingCommandSender,
  EventingParticipation,
  IntentContext,
  ProcessStore,
  RetentionPolicyResolver,
} from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { isZodLikeError, ValidationError } from "@langwatch/handled-error";
import { LogApi } from "@langwatch/log-contract";
import { MetricApi } from "@langwatch/metric-contract";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import {
  MemberNotFoundError,
  OrganizationApi,
  TeamNotFoundError,
} from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { PROJECT_KIND, ProjectApi } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi, UserNotOrganizationMemberError } from "@langwatch/user-contract";
import { WebhookApi } from "@langwatch/webhook-contract";

import type { GovernanceHttpClient } from "../channels/governance-http.channel.ts";
import { governanceListingChannels } from "../channels/governance-listing-channels.registry.ts";
import { HttpAnomalyAlertChannel } from "../channels/http/http.anomaly-alert.channel.ts";
import { ClaudeComplianceReferencePullerAdapter } from "../channels/http/http.claude-compliance.channel.ts";
import { HttpCopilotStudioDataverseChannel } from "../channels/http/http.copilot-studio-dataverse.channel.ts";
import { HttpCopilotStudioChannel } from "../channels/http/http.copilot-studio.channel.ts";
import {
  createGovernanceUrlValidator,
  createSsrfSafeFetch,
  type GovernanceEgressPolicy,
} from "../channels/http/http.governance-http.channel.ts";
import { HttpOttlTransformChannel } from "../channels/http/http.ottl-transform.channel.ts";
import { HttpPollingPullerAdapter } from "../channels/http/http.polling.channel.ts";
import { HttpProviderAccountChannel } from "../channels/http/http.provider-account.channel.ts";
import { killSwitchChannels } from "../channels/kill-switch-channels.registry.ts";
import {
  OutboxAnomalyAlertDelivery,
  requestAnomalyAlertDelivery,
} from "../eventing/anomaly-alert-delivery.intent.ts";
import {
  ANOMALY_ALERT_EVENT_TYPE,
  type AnomalyAlertDeliveryIntent,
} from "../eventing/anomaly-alert-delivery.process.ts";
import { CostRollupWatchProcess } from "../eventing/cost-rollup-watch.process.ts";
import { GovernanceCostChargeMapProjection } from "../eventing/governance-cost-charge.projection.ts";
import { GovernanceCostRollupFoldProjection } from "../eventing/governance-cost-rollup.projection.ts";
import { GovernanceCostRollupStore } from "../eventing/governance-cost-rollup.store.ts";
import type { GovernanceTraceErasurePipeline } from "../eventing/governance-trace-erasure.pipeline.ts";
import {
  IngestionPullEventingAdapter,
  type IngestionPullDefinition,
} from "../eventing/ingestion-pull.pipeline.ts";
import { IngestionPullProcess } from "../eventing/ingestion-pull.process.ts";
import { PulledUsageLedgerProcess } from "../eventing/pulled-usage-ledger.process.ts";
import {
  PulledUsageEventingAdapter,
  type PulledUsageDefinition,
} from "../eventing/pulled-usage.pipeline.ts";
import { AgentDiscoveryService } from "../features/agents/services/agent-discovery.service.ts";
import { GovernanceAgentSyncService } from "../features/agents/services/governance-agent-sync.service.ts";
import { GovernanceAgentsScreenService } from "../features/agents/services/governance-agents-screen.service.ts";
import { cliDoorRefusal } from "../features/cli/rules/governance-cli-answer.rules.ts";
import { DefaultGovernanceCliSessionInventoryService } from "../features/cli/services/cli-session-inventory.service.ts";
import {
  GovernanceCliAccessService,
  type GovernanceCliAccessApi,
} from "../features/cli/services/governance-cli-access.service.ts";
import {
  GovernanceCliActivityService,
  type GovernanceCliActivityApi,
} from "../features/cli/services/governance-cli-activity.service.ts";
import {
  GovernanceCliCredentialService,
  type GovernanceCliCredentialApi,
} from "../features/cli/services/governance-cli-credentials.service.ts";
import { DefaultGovernanceCliBootstrapService } from "../features/cli/services/governance-cli-tool-bootstrap.service.ts";
import { GovernanceCliService } from "../features/cli/services/governance-cli.service.ts";
import { CanonicalCostExtractorService } from "../features/cost/services/canonical-cost-extractor.service.ts";
import { CodingAssistantBillingFactService } from "../features/cost/services/coding-assistant-billing-fact.service.ts";
import { CostRollupDayComparerService } from "../features/cost/services/cost-rollup-day-comparer.service.ts";
import { GovernanceCostBreakdownService } from "../features/cost/services/governance-cost-breakdown.service.ts";
import { GovernanceCostNoticesService } from "../features/cost/services/governance-cost-notices.service.ts";
import { GovernanceCostSummaryService } from "../features/cost/services/governance-cost-summary.service.ts";
import { DatabricksGeniePullerService } from "../features/databricks-genie/services/databricks-genie-puller.service.ts";
import { DepartmentService } from "../features/identity/services/department.service.ts";
import { DirectoryDepartmentSyncService } from "../features/identity/services/directory-department-sync.service.ts";
import { ErasureSuppressionService } from "../features/identity/services/erasure-suppression.service.ts";
import { GovernancePeopleScreenService } from "../features/identity/services/governance-people-screen.service.ts";
import { IdentityMatchSuggestionService } from "../features/identity/services/identity-match-suggestion.service.ts";
import { IdentityMatchService } from "../features/identity/services/identity-match.service.ts";
import { PersonDiscoveryService } from "../features/identity/services/person-discovery.service.ts";
import { PersonListingService } from "../features/identity/services/person-listing.service.ts";
import { SuppressionSnapshotService } from "../features/identity/services/suppression-snapshot.service.ts";
import { GovernanceIngestAccessService } from "../features/ingest/services/governance-ingest-access.service.ts";
import { GovernanceIngestPrincipalService } from "../features/ingest/services/governance-ingest-principal.service.ts";
import { GovernanceIngestReceiverService } from "../features/ingest/services/governance-ingest-receiver.service.ts";
import { GovernanceIngestService } from "../features/ingest/services/governance-ingest.service.ts";
import { QuarantineFillEvaluatorService } from "../features/ingest/services/quarantine-fill.service.ts";
import { ProjectQuarantineTenantResolverService } from "../features/ingest/services/quarantine-tenant.service.ts";
import { nextIngestionPullRunAt } from "../features/ingestion-pull/rules/ingestion-pull-schedule.rules.ts";
import { toPullLifecycleSource } from "../features/ingestion-pull/rules/pull-schedule.rules.ts";
import { ratePulledUsage } from "../features/ingestion-pull/rules/pulled-usage-rate.rules.ts";
import { AnthropicAdminPullerService } from "../features/ingestion-pull/services/anthropic-admin-puller.service.ts";
import { IngestionPullLifecycleService } from "../features/ingestion-pull/services/ingestion-pull-lifecycle.service.ts";
import { IngestionPullListingService } from "../features/ingestion-pull/services/ingestion-pull-listing.service.ts";
import { IngestionPullLogService } from "../features/ingestion-pull/services/ingestion-pull-log.service.ts";
import { IngestionPullMetricsService } from "../features/ingestion-pull/services/ingestion-pull-metrics.service.ts";
import { IngestionPullWorkerService } from "../features/ingestion-pull/services/ingestion-pull-worker.service.ts";
import type { PulledUsageDispatcher } from "../features/ingestion-pull/services/ingestion-pull-worker.service.ts";
import { IngestionPullService } from "../features/ingestion-pull/services/ingestion-pull.service.ts";
import { OpenAiAdminPullerService } from "../features/ingestion-pull/services/openai-admin-puller.service.ts";
import { OpenAiComplianceReferencePullerService } from "../features/ingestion-pull/services/openai-compliance-puller.service.ts";
import { PullDestinationService } from "../features/ingestion-pull/services/pull-destination.service.ts";
import { PulledUsagePricingService } from "../features/ingestion-pull/services/pulled-usage-pricing.service.ts";
import { PulledUsageRecordService } from "../features/ingestion-pull/services/pulled-usage-record.service.ts";
import { PullerRegistryService } from "../features/ingestion-pull/services/puller-registry.service.ts";
import { S3PollingPullerService } from "../features/ingestion-pull/services/s3-puller.service.ts";
import {
  ActivityMonitorService,
  type ActivityMonitorTraces,
} from "../features/ingestion-source/services/ingestion-source-activity.service.ts";
import {
  IngestionSourceFactsService,
  type IngestionSourceFactSenders,
} from "../features/ingestion-source/services/ingestion-source-facts.service.ts";
import { IngestionSourceReadService } from "../features/ingestion-source/services/ingestion-source-read.service.ts";
import {
  IngestionSecretConfiguration,
  IngestionSecretService,
} from "../features/ingestion-source/services/ingestion-source-secret.service.ts";
import { IngestionSourceService } from "../features/ingestion-source/services/ingestion-source.service.ts";
import { IngestionTemplateService } from "../features/ingestion-source/services/ingestion-template.service.ts";
import { SourceCredentialAccessService } from "../features/ingestion-source/services/source-credential-access.service.ts";
import type { AGENT_STOP_COMMANDS } from "../features/kill-switch/eventing/agent-stop.commands.ts";
import {
  type AgentStopPipelineDefinition,
  buildAgentStopPipeline,
} from "../features/kill-switch/eventing/agent-stop.pipeline.ts";
import {
  OutboxKillSwitchAudit,
  recordKillSwitchAudit,
} from "../features/kill-switch/eventing/kill-switch-audit.intent.ts";
import { AgentStopClaimService } from "../features/kill-switch/services/agent-stop-claim.service.ts";
import { AgentStopPlanService } from "../features/kill-switch/services/agent-stop-plan.service.ts";
import { AgentStopTargetService } from "../features/kill-switch/services/agent-stop-target.service.ts";
import {
  type AgentStopCommandSend,
  AgentStopService,
} from "../features/kill-switch/services/agent-stop.service.ts";
import { GovernanceAwsConnectionService } from "../features/kill-switch/services/governance-aws-connection.service.ts";
import { KillSwitchAuditService } from "../features/kill-switch/services/kill-switch-audit.service.ts";
import {
  OutboxOcsfPushDelivery,
  requestOcsfPushDelivery,
} from "../features/ocsf/eventing/ocsf-push-delivery.intent.ts";
import type { OcsfPushIntent } from "../features/ocsf/eventing/ocsf-push-delivery.process.ts";
import { OcsfPushErasureService } from "../features/ocsf/services/ocsf-push-erasure.service.ts";
import { OcsfSiemExportService } from "../features/ocsf/services/ocsf-siem-export.service.ts";
import { OcsfSiemIngestService } from "../features/ocsf/services/ocsf-siem-ingest.service.ts";
import { OcsfSiemPushService } from "../features/ocsf/services/ocsf-siem-push.service.ts";
import { SecurityLakeCallersService } from "../features/ocsf/services/security-lake-callers.service.ts";
import { SecurityLakePullerService } from "../features/ocsf/services/security-lake-puller.service.ts";
import { SecurityLakeReaderService } from "../features/ocsf/services/security-lake-reader.service.ts";
import { SecurityLakeSourceService } from "../features/ocsf/services/security-lake-source.service.ts";
import { PersonaHomeService } from "../features/personal/services/persona-home.service.ts";
import { PersonalIngestionKeyService } from "../features/personal/services/personal-ingestion-key.service.ts";
import { PersonalUsageDashboardService } from "../features/personal/services/personal-usage-dashboard.service.ts";
import { PersonalUsageKeyService } from "../features/personal/services/personal-usage-key.service.ts";
import { DefaultGovernancePersonalUsageService } from "../features/personal/services/personal-usage.service.ts";
import {
  OutboxAgentRegistryDelivery,
  requestAgentRegistryAlert,
  requestAgentRegistryDelivery,
} from "../features/registry/eventing/agent-registry-delivery.intent.ts";
import type {
  AgentRegistryAlertIntent,
  AgentRegistryDeliveryIntent,
} from "../features/registry/eventing/agent-registry-delivery.process.ts";
import { AgentRegistryReadsService } from "../features/registry/services/agent-registry-reads.service.ts";
import { AgentRegistrySettingsService } from "../features/registry/services/agent-registry-settings.service.ts";
import {
  AgentRegistryService,
  type AgentRegistryTrafficPass,
} from "../features/registry/services/agent-registry.service.ts";
import type { GovernanceRepositories } from "../repositories/governance.repositories.ts";
import { governanceOperatorReads } from "../repositories/prisma/prisma.suppression-snapshot.repository.ts";
import { anomalyRuleConfigComplaint } from "../rules/anomaly-rule-config-error.rules.ts";
import { readsAwsAsDeployment } from "../rules/deployment-aws-identity.rules.ts";
import { exemptOriginsOf, vendorBasesOf, type VendorBases } from "../rules/vendor-bases.rules.ts";
import { DefaultGovernanceAdminWorkspaceViewAuditService } from "../services/admin-workspace-view-audit.service.ts";
import { AggregateReconcilerService } from "../services/aggregate-reconciler.service.ts";
import { DefaultGovernanceAiToolCatalogService } from "../services/ai-tool-catalog.service.ts";
import { ModelProviderAiToolCatalogService } from "../services/ai-tool-provider-catalog.service.ts";
import { AiToolProviderReachService } from "../services/ai-tool-provider-reach.service.ts";
import { GovernanceAiToolSlugService } from "../services/ai-tool-slug.service.ts";
import { AnomalyAlertDispatcherService } from "../services/anomaly-alert-dispatcher.service.ts";
import { AnomalyRuleService } from "../services/anomaly-rule.service.ts";
import { AnomalyWebhookDestinationMigrationService } from "../services/anomaly-webhook-destination-migration.service.ts";
import { GovernanceMcpKeyPermissionService } from "../services/governance-mcp-key-permission.service.ts";
import { GovernanceMcpToolsService } from "../services/governance-mcp-tools.service.ts";
import { GovernancePersonalProjectsService } from "../services/governance-personal-projects.service.ts";
import { GovernancePlanGateService } from "../services/governance-plan-gate.service.ts";
import { PostgresGovernancePolicyService } from "../services/governance-policy.service.ts";
import { DefaultGovernanceSetupStateService } from "../services/governance-setup-state.service.ts";
import { GovernanceTenantHistoryService } from "../services/governance-tenant-history.service.ts";
import { GovernanceTraceErasureService } from "../services/governance-trace-erasure.service.ts";
import { GovernanceTraceFactsService } from "../services/governance-trace-facts.service.ts";
import { DefaultGovernanceOcsfExportService } from "../services/ocsf-export.service.ts";
import { OrganizationSessionPolicyService } from "../services/organization-session-policy.service.ts";
import { OrganizationSupportContactService } from "../services/organization-support-contact.service.ts";
import {
  SpendSpikeAnomalyEvaluatorService,
  type SpendSpikeEvaluationSummary,
} from "../services/spend-spike-anomaly-evaluator.service.ts";

const logger = createLogger("langwatch:governance");

type EventingSenders = Readonly<Record<string, EventingCommandSender<unknown>>>;

/** The peers this application reads, resolved from {@link GovernanceModule.dependencies}. */
interface GovernanceAppDependencies {
  /** Anomaly alerts to a rule's registered endpoints, and the endpoints W-11's step creates. */
  webhooks: Pick<WebhookApi, "requestDelivery" | "create" | "archive" | "getAll">;
  /** The push alert each organisation admin gets for a new shadow agent. */
  notifications: Pick<NotificationService, "requestWebPushDelivery">;
  /**
   * The organization a project belongs to, for the project-scoped REST family,
   * and the organization's hidden governance project, which is the tenant an
   * ingestion source's usage rows land in.
   */
  projects: Pick<
    ProjectApi,
    | "getOrganizationId"
    | "findIdByLegacyApiKey"
    | "findInternal"
    | "countWithTraces"
    | "findSharedProjectSlugs"
    | "listActiveByScopes"
    | "listByTeam"
    | "listIdsByOrganization"
    | "findWithTeam"
    | "ensureInternal"
    | "findInternalIds"
    | "findProjectsWithDepartments"
    | "assignProjectDepartment"
    | "findLiveNonGovernanceIdsByOrganization"
    | "findLiveByRef"
    | "findIdentity"
    | "findAggregate"
    | "findLiveAggregateIds"
    | "findPersonalProjectIds"
    | "findReadableProjectIds"
    | "listNamesByIds"
    | "mayRunScheduledWork"
  >;
  /** Agent owns the Agent table: the organization's connected agents, read by project. */
  agents: Pick<AgentApi, "findConnectedInProjects" | "list" | "platformUrl">;
  /** The release flag that decides whether an organization's pulled usage carries a cost. */
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** Where a pulled Genie/Copilot conversation lands as a trace: the OTLP door main routed through. */
  traces: Pick<
    TraceApi,
    | "otlpTraces"
    | "otlpUsageLimit"
    | "getSpendSummary"
    | "findTopModelsByRequests"
    | "findDailySpend"
    | "findModelSpend"
    | "hasTraceWithAttribute"
    | "findTraceCountsByAttribute"
    | "findAgentsSeen"
    | "findErasedTraceIds"
    | "compileLangWatchQLTraceFilter"
    | "listTraceSummaries"
    | keyof ActivityMonitorTraces
  >;
  apiKeys: Pick<
    ApiKeyApi,
    | "revokeCliSessionKey"
    | "applySessionCeiling"
    | "create"
    | "revoke"
    | "findById"
    | "findByLookupId"
    | "findIngestionKeysForUser"
    | "findResolvedToken"
  >;
  gateway: Pick<
    GatewayApi,
    | "findPersonalVirtualKeys"
    | "budgetOverviewForUser"
    | "findSpendDaysForOrganizationProjects"
    | "checkBudget"
    | "resolveApplicableBudgets"
    | "insertSpendDebit"
    | "appendBudgetChange"
    | "getPrincipalSpendSummary"
    | "findPrincipalDailySpend"
    | "findPrincipalModelSpend"
    | "findVirtualKeyById"
    | "disableVirtualKey"
    | "enableVirtualKey"
  >;
  enterpriseGateway: Pick<
    EnterpriseGatewayApi,
    | "listRoutingPolicies"
    | "countRoutingPolicies"
    | "personalVirtualKeyList"
    | "personalVirtualKeyEnsureDefault"
    | "personalVirtualKeyIssue"
  >;
  modelProviders: Pick<
    ModelProviderApi,
    "countEnabledInScopes" | "findEnabledProviderKeysInScopes" | "countInOrganization"
  >;
  users: Pick<UserApi, "findById" | "findByEmail" | "findLastHomePath" | "personalCallerFor">;
  /** Audit-log owns the AuditLog table: workspace-view rows are written and deduped there. */
  auditLog: Pick<AuditLogApi, "record" | "hasRecordedSince" | "findForOrganization">;
  /** Where a push source's OTLP logs and webhook envelopes are collected. */
  logs: Pick<LogApi, "collectOtlpLogs">;
  /** Where a push source's OTLP metrics are collected. */
  metrics: Pick<MetricApi, "collectOtlpMetrics">;
  /** Auth owns CLI bearer validation and revocation. */
  auth: Pick<
    AuthApi,
    | "getCliAccessSession"
    | "findCliTokenRecordsForUser"
    | "revokeCliTokens"
    | "listBrowserSessions"
    | "endBrowserSession"
    | "endBrowserSessionsForIdentifier"
  >;
  /** Entitlements resolve the actual caller organization, never a deployment-global plan. */
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  /**
   * The member's personal workspace: created on demand when they mint their
   * first key, read as it stands when they open their own dashboard.
   */
  organizations: Pick<OrganizationApi, "ensurePersonalWorkspace" | "getPersonalWorkspace"> &
    Pick<
      OrganizationApi,
      | "isMember"
      | "findMembersIncludingDeactivated"
      | "findMemberDepartments"
      | "findMembersWithDepartments"
      | "assignMemberDepartment"
      | "findTeamsWithDepartments"
      | "findMemberTeamIds"
      | "assignTeamDepartment"
      | "findPrimaryIntent"
      | "findMemberById"
      | "getTeam"
      | "getTeamWithMembers"
      | "getMember"
      | "getSessionPolicy"
      | "saveSessionPolicy"
      | "getSettings"
      | "getOrganizationIdByTeamId"
      | "listAllIds"
      | "findAdministrators"
    >;
  /** The SSO directory's external ids, which the identity match reads as proof. */
  scim: Pick<ScimApi, "findDirectoryExternalIds">;
  /**
   * The process's permission engine. Read directly rather than through a port
   * because the one question this feature asks it — may the caller see somebody
   * else's personal keys — is a plain decision at the organization scope.
   */
  permissions: Pick<
    AuthzApi,
    | "getDecision"
    | "findClosedPersonalProjects"
    | "recordPersonalProjectLooks"
    | "findLiveSharedProjectGrants"
    | "attachSharedProjectGrant"
    | "awaitSharedProjectGrants"
    | "revokeSharedProjectGrants"
    | "getStanding"
    | "hasApiKeyPermission"
  >;
  /** Each tenant's retention, which the pull and usage event rows are stamped with. */
  retention: Pick<DataRetentionApi, "getResolvedForProject">;
}

/** How a process installs this application: its peers, its config, its secrets, its repositories. */
type GovernanceSetup = Readonly<{
  dependencies: FeatureSetup<typeof GovernanceModule.dependencies, undefined>["dependencies"];
  config: GovernanceConfig | undefined;
  resources: FeatureSetup<typeof GovernanceModule.dependencies, undefined>["resources"];
  secrets: FeatureSetup<typeof GovernanceModule.dependencies, undefined>["secrets"];
  repositories: GovernanceRepositories;
}>;

export class GovernanceModule implements GovernanceRestApi {
  static readonly contract: typeof GovernanceRestApi = GovernanceRestApi;
  /**
   * The peer modules this application reads. A peer is never a member:
   * the process resolves each token and hands the app the peer's own API, so
   * governance names what it needs rather than being handed a narrowed copy
   * whichever composition root happened to build it.
   */
  static readonly dependencies = {
    agents: AgentApi,
    projects: ProjectApi,
    auth: AuthApi,
    entitlements: EntitlementApi,
    organizations: OrganizationApi,
    permissions: AuthzApi,
    scim: ScimApi,
    featureFlags: FeatureFlagApi,
    traces: TraceApi,
    apiKeys: ApiKeyApi,
    gateway: GatewayApi,
    enterpriseGateway: EnterpriseGatewayApi,
    modelProviders: ModelProviderApi,
    users: UserApi,
    auditLog: AuditLogApi,
    logs: LogApi,
    metrics: MetricApi,
    webhooks: WebhookApi,
    /** Push alerts to organisation admins about new shadow agents. */
    notifications: NotificationService,
    /** Each tenant's retention, which the pull and usage event rows are stamped with. */
    retention: DataRetentionApi,
  };
  static readonly config = governanceConfig;
  static readonly secrets = governanceSecrets;
  static readonly operatorReads: Readonly<Record<string, unknown>> = governanceOperatorReads;

  static async create({
    config,
    dependencies,
    repositories,
    secrets,
  }: GovernanceSetup): Promise<GovernanceModule> {
    const erasureSuppression = await secrets.into(
      governanceSecrets.erasurePseudonymSecret,
      (erasureSecret) =>
        ErasureSuppressionService.create({
          suppressions: repositories.erasedIdentifierSuppressions,
          snapshot: repositories.suppressionSnapshot,
          erasureSecret,
        }),
    );
    const ingestionSecrets = await secrets.into(governanceSecrets.ingestionSecretPepper, (pepper) =>
      IngestionSecretService.create(IngestionSecretConfiguration.create({ pepper: pepper ?? "" })),
    );
    // Main posted OTTL to LW_GATEWAY_INTERNAL_URL, then LW_GATEWAY_BASE_URL; only the legacy leaf is shared today.
    const ottl = await secrets.into(governanceSecrets.ottlSigningSecret, (secret) =>
      HttpOttlTransformChannel.create({
        baseUrl: config?.gatewayInternalUrl ?? config?.gatewayLegacyUrl ?? null,
        secret,
      }),
    );
    return new GovernanceModule({
      ottl,
      ingestionSecrets,
      dependencies: {
        agents: dependencies.agents,
        projects: dependencies.projects,
        auth: dependencies.auth,
        entitlements: dependencies.entitlements,
        organizations: dependencies.organizations,
        permissions: dependencies.permissions,
        scim: dependencies.scim,
        featureFlags: dependencies.featureFlags,
        traces: dependencies.traces,
        apiKeys: dependencies.apiKeys,
        gateway: dependencies.gateway,
        enterpriseGateway: dependencies.enterpriseGateway,
        modelProviders: dependencies.modelProviders,
        users: dependencies.users,
        auditLog: dependencies.auditLog,
        logs: dependencies.logs,
        metrics: dependencies.metrics,
        webhooks: dependencies.webhooks,
        notifications: dependencies.notifications,
        retention: dependencies.retention,
      },
      repositories,
      erasureSuppression,
      gatewayBaseUrl: governanceGatewayBaseUrl({ config }),
      publicBaseUrl: config?.publicBaseUrl,
      ingestRateLimitDisabled: config?.ingestRateLimitDisabled ?? false,
      // Main's default: local addresses allowed unless BLOCK_LOCAL_HTTP_CALLS says otherwise.
      pullEgress: {
        blockLocal: config?.blockLocalHttpCalls ?? false,
        allowedHosts: config?.allowedProxyHosts ?? [],
      },
      vendorBases: vendorBasesOf({ config }),
      // A self-hosted operator's own AWS identity (an instance or pod role) reads a keyless S3 source.
      deploymentAwsIdentity: readsAwsAsDeployment({ config }),
      bedrockAgentEndpoint: config?.bedrockAgentEndpoint,
      isSaas: config?.isSaas ?? false,
    });
  }

  private constructor({
    ottl,
    ingestionSecrets,
    dependencies,
    repositories,
    erasureSuppression,
    gatewayBaseUrl,
    publicBaseUrl,
    ingestRateLimitDisabled,
    pullEgress,
    vendorBases,
    deploymentAwsIdentity,
    bedrockAgentEndpoint,
    isSaas,
  }: {
    ottl: GovernanceOttlGateway;
    ingestionSecrets: IngestionSecretService;
    dependencies: GovernanceAppDependencies;
    repositories: GovernanceRepositories;
    erasureSuppression: ErasureSuppressionService;
    gatewayBaseUrl: string;
    publicBaseUrl: string | undefined;
    ingestRateLimitDisabled: boolean;
    pullEgress: GovernanceEgressPolicy;
    vendorBases: VendorBases;
    deploymentAwsIdentity: boolean;
    bedrockAgentEndpoint: string | undefined;
    isSaas: boolean;
  }) {
    this.#traceErasure = GovernanceTraceErasureService.create({
      rows: repositories.rollupErasure,
      pushes: this.#ocsfPushErasure,
    });
    this.deploymentAwsIdentity = deploymentAwsIdentity;
    this.dependencies = dependencies;
    this.vendorBases = vendorBases;
    this.pullEgress = pullEgress;
    this.repositories = repositories;
    const tenantHistory = GovernanceTenantHistoryService.create({
      projects: dependencies.projects,
      history: repositories.tenantHistory,
    });
    this.tenantHistory = tenantHistory;
    const apiOcsfPushOutbox = repositories.ocsfPushIntents
      ? OutboxOcsfPushDelivery.create(repositories.ocsfPushIntents)
      : undefined;
    this.ocsfPush = OcsfSiemPushService.create({
      events: repositories.ocsfEvents,
      projects: dependencies.projects,
      webhooks: dependencies.webhooks,
      traces: dependencies.traces,
      entitlements: {
        hasEnterprisePlan: async (organizationId) =>
          isEnterpriseTier(
            (await dependencies.entitlements.getActivePlan({ organizationId })).type,
          ),
      },
      outbox: () => this.#ocsfPushOutbox ?? apiOcsfPushOutbox,
    });
    this.ocsfSiemIngest = OcsfSiemIngestService.create({
      events: repositories.ocsfEvents,
      projects: tenantHistory,
      now: () => nowInstant().epochMilliseconds,
    });
    const personalProjects = GovernancePersonalProjectsService.create(dependencies.permissions);
    this.ocsfSiemExport = OcsfSiemExportService.create({
      events: repositories.ocsfEvents,
      projects: dependencies.projects,
      personalProjects,
      traces: dependencies.traces,
      auditLog: dependencies.auditLog,
      now: () => nowInstant().epochMilliseconds,
    });
    this.anomalyRules = AnomalyRuleService.create({ repository: repositories.anomalyRules });
    this.aggregateReconciler = AggregateReconcilerService.create({
      lock: repositories.aggregateReconcileLock,
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      grants: dependencies.permissions,
      now: nowInstant,
    });
    this.anomalyWebhookMigration = AnomalyWebhookDestinationMigrationService.create({
      rules: repositories.anomalyRules,
      organizationIds: (input) => dependencies.organizations.listAllIds(input),
      createEndpoint: (command) => dependencies.webhooks.create(command),
      archiveEndpoint: (input) => dependencies.webhooks.archive(input),
      alertEventType: ANOMALY_ALERT_EVENT_TYPE,
    });
    this.activityMonitor = ActivityMonitorService.create({
      repository: repositories.activityMonitor,
      projects: dependencies.projects,
      traces: dependencies.traces,
    });
    this.planGate = GovernancePlanGateService.create({ entitlements: dependencies.entitlements });
    this.costAttributionPolicy = PostgresGovernancePolicyService.create(
      repositories.costAttributionPolicies,
    );
    this.codingAssistantBilling = CodingAssistantBillingFactService.create({
      policies: repositories.costAttributionPolicies,
      organizationIds: (input) => dependencies.organizations.listAllIds(input),
      // The command's schema is the event data with the envelope merged in, never a wrapper.
      record: ({ tenantId, occurredAt, data }) =>
        this.codingAssistantBillingSender("recordCodingAssistantBilling").send({
          tenantId,
          occurredAt,
          ...data,
        }),
      recordMany: (commands) =>
        this.codingAssistantBillingSender("recordCodingAssistantBilling").sendBatch(
          commands.map(({ tenantId, occurredAt, data }) => ({ tenantId, occurredAt, ...data })),
        ),
    });
    this.sessionPolicy = OrganizationSessionPolicyService.create({
      organizations: dependencies.organizations,
      loginKeys: dependencies.apiKeys,
    });
    this.cliSessions = DefaultGovernanceCliSessionInventoryService.create({
      auth: dependencies.auth,
      loginKeys: dependencies.apiKeys,
      auditLog: dependencies.auditLog,
    });
    this.departments = DepartmentService.create({
      repository: repositories.departments,
      organizations: dependencies.organizations,
      projects: dependencies.projects,
    });
    this.erasureSuppression = erasureSuppression;
    // One instance: the erasure refreshes the very snapshot the cost fold reads (ADR-128 §9 step 5).
    this.suppressionSnapshot = SuppressionSnapshotService.create({
      load: () => erasureSuppression.loadSnapshot(),
    });
    this.identityMatches = IdentityMatchService.create({
      discoveredPeople: repositories.discoveredPeople,
      matches: repositories.identityMatches,
      suggestions: repositories.identityMatchSuggestions,
      organizations: dependencies.organizations,
      directory: dependencies.scim,
    });
    this.agentSync = GovernanceAgentSyncService.create({
      sources: repositories.ingestionSources,
      projects: dependencies.projects,
      listings: repositories.ingestionPullRuns,
      dispatch: (command) => this.agentListingSender().send(command),
    });
    this.agentsScreen = GovernanceAgentsScreenService.create({
      personalProjects,
      agents: dependencies.agents,
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      discoveredAgents: repositories.discoveredAgents,
      registry: repositories.agentRegistry,
    });
    this.agentRegistry = AgentRegistryService.create({
      personalProjects,
      registry: repositories.agentRegistry,
      discoveredAgents: repositories.discoveredAgents,
      agents: dependencies.agents,
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      traces: dependencies.traces,
      webhooks: dependencies.webhooks,
      standing: dependencies.permissions,
      entitlements: {
        hasEnterprisePlan: async (organizationId) =>
          isEnterpriseTier(
            (await dependencies.entitlements.getActivePlan({ organizationId })).type,
          ),
      },
      outbox: () => this.#agentRegistryOutbox,
      settings: repositories.agentRegistrySettings,
      publicBaseUrl: publicBaseUrl ?? "",
    });
    this.agentRegistrySettings = AgentRegistrySettingsService.create({
      settings: repositories.agentRegistrySettings,
    });
    this.agentRegistryReads = AgentRegistryReadsService.create({
      personalProjects,
      registry: repositories.agentRegistry,
      publicBaseUrl: publicBaseUrl ?? "",
      now: nowInstant,
    });
    this.costSummary = GovernanceCostSummaryService.create({
      costRollup: repositories.costRollup,
      projects: dependencies.projects,
      gateway: dependencies.gateway,
      seats: repositories.ocsfEvents,
      notices: GovernanceCostNoticesService.create({
        sources: repositories.ingestionSources,
        costRollup: repositories.costRollup,
      }),
    });
    this.costBreakdown = GovernanceCostBreakdownService.create({
      costRollup: repositories.costRollup,
      projects: dependencies.projects,
      discoveredPeople: repositories.discoveredPeople,
    });
    this.people = GovernancePeopleScreenService.create({
      discoveredPeople: repositories.discoveredPeople,
      matches: repositories.identityMatches,
      suggestions: repositories.identityMatchSuggestions,
      departments: this.departments,
      organizations: dependencies.organizations,
    });
    this.identityMatchSuggestions = IdentityMatchSuggestionService.create({
      discoveredPeople: repositories.discoveredPeople,
      matches: repositories.identityMatches,
      suggestions: repositories.identityMatchSuggestions,
      organizations: dependencies.organizations,
    });
    this.templates = IngestionTemplateService.create({
      repository: repositories.ingestionTemplates,
    });
    this.aiTools = DefaultGovernanceAiToolCatalogService.create({
      repository: repositories.aiTools,
      slugs: GovernanceAiToolSlugService.create(),
      providers: ModelProviderAiToolCatalogService.create(),
      reach: AiToolProviderReachService.create({
        organizations: dependencies.organizations,
        projects: dependencies.projects,
        modelProviders: dependencies.modelProviders,
      }),
      departments: repositories.departments,
      routingPolicies: dependencies.enterpriseGateway,
      sources: repositories.ingestionSources,
      members: dependencies.organizations,
      billingFacts: this.codingAssistantBilling,
      diagnostics: { warn: (message, context) => logger.warn(context, message) },
    });
    this.ingestionKeys = PersonalIngestionKeyService.create({
      apiKeys: dependencies.apiKeys,
      organizations: dependencies.organizations,
      templates: repositories.ingestionTemplates,
      auditLog: dependencies.auditLog,
    });
    const keyPermissions = GovernanceMcpKeyPermissionService.create({
      apiKeys: dependencies.apiKeys,
      permissions: dependencies.permissions,
    });
    this.mcpTools = GovernanceMcpToolsService.create({
      projects: dependencies.projects,
      governance: this,
      permissions: {
        holdsOrganizationPermission: ({ userId, organizationId, permission }) =>
          this.permittedOn("organization", organizationId, { userId, permission }),
        holdsKeyProjectPermission: (input) => keyPermissions.holds(input),
        keyStandingOf: (input) => keyPermissions.standingOf(input),
      },
    });
    this.setupState = DefaultGovernanceSetupStateService.create({
      repository: repositories.setupState,
      keys: dependencies.gateway,
      routingPolicies: dependencies.enterpriseGateway,
      projects: dependencies.projects,
      traces: dependencies.traces,
    });
    this.personaHome = PersonaHomeService.create({
      setupState: this.setupState,
      projects: dependencies.projects,
      entitlements: dependencies.entitlements,
      permissions: dependencies.permissions,
      users: dependencies.users,
      featureFlags: dependencies.featureFlags,
      organizations: dependencies.organizations,
      isSaas,
    });
    this.workspaceViews = DefaultGovernanceAdminWorkspaceViewAuditService.create({
      auditLog: dependencies.auditLog,
      teams: dependencies.organizations,
      targets: dependencies.projects,
      projects: tenantHistory,
      events: this.ocsfPush,
      diagnostics: { warn: (message, context) => logger.warn(context, message) },
    });
    this.ocsfExport = DefaultGovernanceOcsfExportService.create({
      projects: dependencies.projects,
      events: repositories.ocsfEvents,
    });
    this.quarantineFill = QuarantineFillEvaluatorService.create({
      tenant: ProjectQuarantineTenantResolverService.create(tenantHistory),
      traces: dependencies.traces,
    });
    const anomalyDiagnostics = {
      warn: (message: string, context: Record<string, unknown>) => logger.warn(context, message),
    };
    this.traceFacts = GovernanceTraceFactsService.create({
      kpis: repositories.anomalySpend,
      ocsf: this.ocsfPush,
      traces: dependencies.traces,
      projects: dependencies.projects,
      diagnostics: anomalyDiagnostics,
    });
    this.spendSpikes = SpendSpikeAnomalyEvaluatorService.create({
      repository: repositories.spendSpikeAnomalies,
      standing: dependencies.permissions,
      projects: dependencies.projects,
      spend: repositories.anomalySpend,
      dispatcher: AnomalyAlertDispatcherService.create({
        http: HttpAnomalyAlertChannel.create(),
        outbox: () => this.#anomalyAlertOutbox,
        diagnostics: anomalyDiagnostics,
      }),
      diagnostics: anomalyDiagnostics,
    });
    this.pullLifecycle = IngestionPullLifecycleService.create({
      repository: repositories.ingestionPullLifecycle,
      projects: dependencies.projects,
      tenant: {
        resolveTenantId: async (organizationId) =>
          (
            await tenantHistory.ensureInternal({
              organizationId,
              kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
            })
          ).id,
      },
      commands: {
        configure: (input) => this.ingestionPullSender("configure").send(input),
        disable: (input) => this.ingestionPullSender("disable").send(input),
      },
    });
    this.ingestionSources = IngestionSourceService.create({
      repository: repositories.ingestionSources,
      projects: {
        ensureInternal: (input) => tenantHistory.ensureInternal(input),
        listActiveByScopes: (input) => dependencies.projects.listActiveByScopes(input),
        findWithTeam: (id) => dependencies.projects.findWithTeam(id),
      },
      entitlements: {
        hasEnterprisePlan: async (organizationId) =>
          isEnterpriseTier(
            (await dependencies.entitlements.getActivePlan({ organizationId })).type,
          ),
      },
      lifecycle: { sync: (source) => this.pullLifecycle.sync(toPullLifecycleSource(source)) },
      secrets: ingestionSecrets,
      destinations: PullDestinationService.create({
        configuredBase: vendorBases.databricksWorkspace,
        dataverseEnvironmentBase: vendorBases.dataverseEnvironment,
        validateUrl: createGovernanceUrlValidator({
          policy: pullEgress,
          exemptOrigins: exemptOriginsOf({ bases: vendorBases }),
        }),
      }),
      providerAccounts: HttpProviderAccountChannel.create({ vendorBases }),
      diagnostics: { warn: (message, context) => logger.warn(context, message) },
      ottl,
      facts: this.ingestionSourceFacts,
      deploymentAwsIdentity,
    });
    this.ottl = ottl;
    this.sourceReads = IngestionSourceReadService.create({
      sources: this.ingestionSources,
      pullRuns: repositories.ingestionPullRuns,
      projects: dependencies.projects,
    });
    this.securityLakeCallers = SecurityLakeCallersService.create({
      events: repositories.ocsfEvents,
      traces: dependencies.traces,
      projects: dependencies.projects,
    });
    this.securityLakeSources = SecurityLakeSourceService.create({
      sources: this.ingestionSources,
      pullRuns: this.sourceReads,
      queue: governanceListingChannels.live.securityLakeQueue.create({ egress: pullEgress }),
      events: repositories.ocsfEvents,
      projects: dependencies.projects,
    });
    // The source store opens stored credentials under CREDENTIALS_SECRET, the key main sealed them with.
    const sourceCredentials = SourceCredentialAccessService.create({
      sources: repositories.ingestionSources,
    });
    const http: GovernanceHttpClient = {
      fetch: createSsrfSafeFetch(pullEgress, {
        exemptOrigins: exemptOriginsOf({ bases: vendorBases }),
      }),
    };
    this.http = http;
    const channels = governanceListingChannels.live;
    const signIn = channels.providerSignIn.create({ http, vendorBases });
    this.agentDiscovery = AgentDiscoveryService.create({
      agents: repositories.discoveredAgents,
      sourceCredentials,
      signIn,
      genieSpaces: channels.genieSpaces.create({ http }),
      copilotBots: channels.copilotBots.create({ http, vendorBases }),
      awsAgentInventory: channels.awsAgentInventory.create({ vendorBases }),
      vertexAgentEngine: channels.vertexAgentEngine.create({ http, vendorBases }),
      ardRegistry: channels.ardRegistry.create({ http }),
      awsConnections: repositories.awsConnections,
      registry: this.agentRegistry,
    });
    this.personListing = PersonListingService.create({
      sourceCredentials,
      suppression: erasureSuppression,
      discovery: PersonDiscoveryService.create({ people: repositories.discoveredPeople }),
      signIn,
      adminApiUsers: channels.adminApiUsers.create({ http, vendorBases }),
      microsoftDirectory: channels.microsoftDirectory.create({ http, vendorBases }),
      databricksScimUsers: channels.databricksScimUsers.create({ http }),
    });
    const servingEndpoints = killSwitchChannels.live.servingEndpoints.create({ http });
    const bedrockAliases = killSwitchChannels.live.bedrockAliases.create({
      endpoint: bedrockAgentEndpoint,
    });
    this.agentStopPlans = AgentStopPlanService.create({
      plans: repositories.agentStopPlans,
      registry: repositories.agentRegistry,
      sources: repositories.ingestionSources,
      awsConnections: repositories.awsConnections,
      virtualKeys: dependencies.gateway,
      sourceCredentials,
      signIn,
      servingEndpoints,
      bedrock: bedrockAliases,
    });
    const killSwitchAudit = KillSwitchAuditService.create({
      auditLog: dependencies.auditLog,
      outbox: () => this.#killSwitchAuditOutbox,
    });
    this.awsConnections = GovernanceAwsConnectionService.create({
      connections: repositories.awsConnections,
      plans: repositories.agentStopPlans,
      stops: repositories.agentStops,
      audit: killSwitchAudit,
    });
    const sendAgentStop: AgentStopCommandSend = async (name, payload) => {
      await this.agentStopSender(name).send(payload);
    };
    this.agentStops = AgentStopService.create({
      stops: repositories.agentStops,
      claims: AgentStopClaimService.create({
        claims: repositories.agentStopClaims,
        stops: repositories.agentStops,
      }),
      plans: this.agentStopPlans,
      locks: repositories.killSwitchLock,
      registry: repositories.agentRegistry,
      audit: killSwitchAudit,
      send: sendAgentStop,
    });
    this.agentStopTargets = AgentStopTargetService.create({
      send: sendAgentStop,
      sourceCredentials,
      signIn,
      servingEndpoints,
      awsConnections: repositories.awsConnections,
      priorStates: repositories.agentStopTargetPriorStates,
      bedrock: bedrockAliases,
      virtualKeys: dependencies.gateway,
      registry: this.agentRegistry,
      stops: repositories.agentStops,
      plans: this.agentStopPlans,
      locks: repositories.killSwitchLock,
      auditLog: dependencies.auditLog,
    });

    this.personalUsageDashboards = PersonalUsageDashboardService.create({
      usage: DefaultGovernancePersonalUsageService.create({
        traces: dependencies.traces,
        ledger: dependencies.gateway,
      }),
      organizations: dependencies.organizations,
      projects: dependencies.projects,
    });
    this.personalUsageKeys = PersonalUsageKeyService.create({
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      users: dependencies.users,
      rollups: this.personalUsageDashboards,
    });
    const supportContacts = OrganizationSupportContactService.create({
      repository: repositories.supportContacts,
      organizations: dependencies.organizations,
    });
    this.cliBootstraps = DefaultGovernanceCliBootstrapService.create({
      catalog: this.aiTools,
      budgets: { overviewForUser: (input) => dependencies.gateway.budgetOverviewForUser(input) },
      contacts: {
        findAdminEmail: (organizationId) => supportContacts.findSupportContact({ organizationId }),
      },
      gatewayUrl: gatewayBaseUrl,
    });
    this.cliTokenDoor = CliTokenIdentity.create({
      verify: async (presented) => {
        const session = await dependencies.auth.getCliAccessSession(presented);
        // A session consented to one project (hosted MCP) never reaches the organization tier.
        if (session.projectLocked) throw new OrganizationInvalidCredentialsError();
        return session;
      },
      permitted: (input) => this.dependencies.permissions.getDecision(input),
      refusal: cliDoorRefusal({ publicBaseUrl }),
    });
    this.cliAccessService = GovernanceCliAccessService.create({
      sessions: dependencies.auth,
      users: dependencies.users,
      organizations: dependencies.organizations,
    });
    this.cliCredentialService = GovernanceCliCredentialService.create({
      personalKeys: dependencies.enterpriseGateway,
      ingestionKeys: this.ingestionKeys,
      aiTools: this.aiTools,
      users: dependencies.users,
      projects: dependencies.projects,
      supportContacts: () => supportContacts,
      ensurePersonalWorkspace: (input) => dependencies.organizations.ensurePersonalWorkspace(input),
      getPersonalWorkspace: (input) => dependencies.organizations.getPersonalWorkspace(input),
      permittedOnProject: (input) => this.permittedOn("project", input.projectId, input),
      budgets: dependencies.gateway,
      publicBaseUrl,
    });
    this.cliActivityService = GovernanceCliActivityService.create({
      sources: this.ingestionSources,
      activity: this.activityMonitor,
    });
    this.cliService = GovernanceCliService.create({
      access: this.cliAccessService,
      credentials: this.cliCredentialService,
      activity: this.cliActivityService,
      bootstraps: this.cliBootstraps,
      budgets: dependencies.gateway,
      setupState: this.setupState,
      templates: this.templates,
      ingestionKeys: this.ingestionKeys,
    });
    this.ingestService = GovernanceIngestService.create({
      access: GovernanceIngestAccessService.create({
        sources: this.ingestionSources,
        rateLimits: repositories.rateLimits,
        rateLimitDisabled: ingestRateLimitDisabled,
      }),
      receiver: GovernanceIngestReceiverService.create({
        sources: this.ingestionSources,
        costEvents: CanonicalCostExtractorService.create(),
        ottl,
        projects: tenantHistory,
        directory: GovernanceIngestPrincipalService.create({
          organizations: dependencies.organizations,
        }),
        traceCollection: (input) => dependencies.traces.otlpTraces(input),
        allowance: dependencies.traces,
        // Main's DEFAULT_PII_REDACTION_LEVEL for every push receiver.
        logCollection: (input) =>
          dependencies.logs.collectOtlpLogs({ ...input, piiRedactionLevel: "ESSENTIAL" }),
        metricCollection: (input) =>
          dependencies.metrics.collectOtlpMetrics({ ...input, piiRedactionLevel: "ESSENTIAL" }),
        spend: dependencies.gateway,
      }),
    });
  }

  private readonly dependencies: GovernanceAppDependencies;
  /** Every ensure of the governance tenant goes through here, so its history stays complete (Q60). */
  private readonly tenantHistory: GovernanceTenantHistoryService;
  private readonly anomalyRules: AnomalyRuleService;
  private readonly activityMonitor: ActivityMonitorService;
  private readonly planGate: GovernancePlanGateService;
  private readonly cliSessions: DefaultGovernanceCliSessionInventoryService;
  private readonly sessionPolicy: OrganizationSessionPolicyService;
  private readonly costAttributionPolicy: PostgresGovernancePolicyService;
  /** Q82: the billed facts trace folds; the backfill task records them for existing configs. */
  readonly codingAssistantBilling: CodingAssistantBillingFactService;
  /** ADR-177 decision 3: aggregate members as shared reads; the reconcile process manager runs it. */
  readonly aggregateReconciler: AggregateReconcilerService;
  /** W-11: the deploy step moving inline anomaly webhooks onto endpoints. */
  readonly anomalyWebhookMigration: AnomalyWebhookDestinationMigrationService;
  private readonly people: GovernancePeopleScreenService;
  private readonly agentsScreen: GovernanceAgentsScreenService;
  /** The organisation's agent registry, its ARD view and change feed (specs/agent-registry.feature). */
  readonly agentRegistry: AgentRegistryService;
  private readonly agentStopPlans: AgentStopPlanService;
  private readonly agentStops: AgentStopService;
  private readonly agentStopTargets: AgentStopTargetService;
  private readonly awsConnections: GovernanceAwsConnectionService;
  private agentStopCommands: EventingSenders | undefined;
  private readonly agentRegistryReads: AgentRegistryReadsService;
  private readonly agentRegistrySettings: AgentRegistrySettingsService;
  private readonly costBreakdown: GovernanceCostBreakdownService;
  private readonly costSummary: GovernanceCostSummaryService;
  private readonly aiTools: DefaultGovernanceAiToolCatalogService;
  private readonly agentSync: GovernanceAgentSyncService;
  private readonly departments: DepartmentService;
  private readonly agentDiscovery: AgentDiscoveryService;
  private readonly personListing: PersonListingService;
  private readonly templates: IngestionTemplateService;
  private readonly ingestionKeys: PersonalIngestionKeyService;
  private readonly mcpTools: GovernanceMcpToolsService;
  private readonly setupState: DefaultGovernanceSetupStateService;
  private readonly workspaceViews: DefaultGovernanceAdminWorkspaceViewAuditService;
  private readonly pullLifecycle: IngestionPullLifecycleService;
  private readonly ingestionSources: IngestionSourceService;
  /** The created and went-live facts nurturing reacts to; senders arrive at registration. */
  private readonly ingestionSourceFacts = IngestionSourceFactsService.create({
    reportError: (error) => logger.warn({ error }, "ingestion source fact not recorded"),
  });
  private readonly sourceReads: IngestionSourceReadService;
  private readonly securityLakeCallers: SecurityLakeCallersService;
  private readonly securityLakeSources: SecurityLakeSourceService;
  private readonly personaHome: PersonaHomeService;
  private readonly ottl: GovernanceOttlGateway;
  private readonly ocsfExport: DefaultGovernanceOcsfExportService;
  private readonly quarantineFill: QuarantineFillEvaluatorService;
  private readonly spendSpikes: SpendSpikeAnomalyEvaluatorService;
  private readonly traceFacts: GovernanceTraceFactsService;
  private readonly erasureSuppression: ErasureSuppressionService;
  private readonly suppressionSnapshot: SuppressionSnapshotService;
  private readonly identityMatches: IdentityMatchService;
  private readonly identityMatchSuggestions: IdentityMatchSuggestionService;
  private readonly repositories: GovernanceRepositories;
  private readonly http: GovernanceHttpClient;
  private readonly vendorBases: VendorBases;
  private readonly pullEgress: GovernanceEgressPolicy;
  private readonly deploymentAwsIdentity: boolean;
  private ingestionPullCommands: EventingSenders | undefined;
  private pulledUsageCommands: EventingSenders | undefined;
  private codingAssistantBillingCommands: EventingSenders | undefined;
  private readonly personalUsageDashboards: PersonalUsageDashboardService;
  private readonly personalUsageKeys: PersonalUsageKeyService;
  private readonly cliBootstraps: DefaultGovernanceCliBootstrapService;
  private readonly cliAccessService: GovernanceCliAccessApi;
  /** The CLI token door `governanceCliRest` authenticates at; Auth verifies the bearer. */
  readonly cliTokenDoor: CliTokenIdentity;
  private readonly cliCredentialService: GovernanceCliCredentialApi;
  private readonly cliActivityService: GovernanceCliActivityApi;
  private readonly cliService: GovernanceCliService;
  private readonly ingestService: GovernanceIngestService;

  /**
   * One permission question at one scope. Both CLI families ask it — the gate
   * at organization tier, the credential routes at project tier — and asking
   * it here is what keeps the deployment's AuthZ graph a single member rather
   * than a function each service is handed separately.
   */
  private async permittedOn(
    tier: "organization" | "project",
    id: string,
    input: { userId: string; permission: AuthzPermission },
  ): Promise<boolean> {
    const { permitted } = await this.dependencies.permissions.getDecision({
      userId: input.userId,
      permission: input.permission,
      scope: { tier, id },
    });

    return permitted;
  }

  // ── The CLI governance plane ──────────────────────────────────────────────

  /** The bearer, the plan and the RBAC permission, in that order. */
  /** ingestion_pull_processing for this role: the worker also hosts main's pull process manager. */
  ingestionPullPipeline({
    participation,
  }: {
    participation: EventingParticipation;
  }): IngestionPullDefinition {
    const runStatusStore = this.repositories.ingestionPullRuns;
    const retention = this.tenantRetention();
    if (participation === "produce") {
      return IngestionPullEventingAdapter.create({ runStatusStore, retention }).build();
    }
    return IngestionPullEventingAdapter.create({
      runStatusStore,
      retention,
      process: this.ingestionPullProcess(),
    }).build();
  }

  connectIngestionPull(commands: EventingSenders): void {
    this.ingestionPullCommands = commands;
  }

  /** The kill switch's `agent_stop` pipeline; its process managers run only where it consumes. */
  agentStopPipeline({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "deleteDispatchedBefore">;
  }): AgentStopPipelineDefinition {
    return buildAgentStopPipeline({
      store: this.repositories.agentStops,
      executors: this.agentStopTargets,
      audit: { record: (intent) => this.recordKillSwitchAudit(intent), processStore },
    });
  }

  connectAgentStop(commands: EventingSenders): void {
    this.agentStopCommands = commands;
  }

  private agentStopSender(name: keyof typeof AGENT_STOP_COMMANDS) {
    const sender = this.agentStopCommands?.[name];
    if (!sender) throw new Error(`governance_agent_stop is not registered for ${name}`);
    return sender;
  }

  /** Main's `governanceKpisSync` + `governanceOcsfEventsSync`, pulled: the window's governance traces. */
  pullGovernanceTraceFacts(window: { fromMs: number; toMs: number }): Promise<{ written: number }> {
    return this.traceFacts.pull(window);
  }

  /** Main's `spendSpikeAnomalyWorker` tick: every active spend_spike rule against `governance_kpis`. */
  evaluateSpendSpikes(): Promise<SpendSpikeEvaluationSummary> {
    return this.spendSpikes.evaluateAll();
  }

  #anomalyAlertOutbox: OutboxAnomalyAlertDelivery | undefined;
  #agentRegistryOutbox: OutboxAgentRegistryDelivery | undefined;
  #killSwitchAuditOutbox: OutboxKillSwitchAudit | undefined;
  #ocsfPushOutbox: OutboxOcsfPushDelivery | undefined;
  private readonly ocsfPush: OcsfSiemPushService;
  private readonly ocsfSiemExport: OcsfSiemExportService;
  private readonly ocsfSiemIngest: OcsfSiemIngestService;

  readonly #ocsfPushErasure = OcsfPushErasureService.create();
  readonly #traceErasure: GovernanceTraceErasureService;

  /** governance_trace_erasure: this owner's part of a GDPR erasure (ADR-217). */
  traceErasurePipeline(): GovernanceTraceErasurePipeline {
    return this.#traceErasure.pipeline;
  }

  connectTraceErasure(commands: EventingCommands<GovernanceTraceErasurePipeline>): void {
    this.#traceErasure.connect(commands);
  }

  /** A built pipeline means an outbox: written OCSF batches fan out to SIEM endpoints from here on. */
  connectOcsfPushOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents" | "rewriteOutboxPayloads">;
  }): void {
    this.#ocsfPushOutbox = OutboxOcsfPushDelivery.create(processStore);
    this.#ocsfPushErasure.bindOutbox(processStore);
  }

  /** The OCSF push intent's handler: one WebhookApi.requestDelivery per batch and endpoint. */
  requestOcsfPushDelivery(intent: OcsfPushIntent, context: IntentContext): Promise<void> {
    return requestOcsfPushDelivery(this.dependencies.webhooks)(intent, context);
  }

  listOcsfEvents(
    input: OcsfExportWindow & { sourceType?: string; sourceId?: string },
  ): Promise<OcsfEventsPage> {
    return this.ocsfSiemExport.listEvents(input);
  }

  listOcsfProjectTraces(
    input: OcsfExportWindow & { reader: GovernanceReader; projectId?: string },
  ): Promise<OcsfEventsPage> {
    return this.ocsfSiemExport.listProjectTraces(input);
  }

  listOcsfAudit(input: OcsfExportWindow & { reader: GovernanceReader }): Promise<OcsfEventsPage> {
    return this.ocsfSiemExport.listAudit(input);
  }

  ingestOcsfEvents(
    input: OcsfIngestRequest & { organizationId: string },
  ): Promise<OcsfIngestResponse> {
    return this.ocsfSiemIngest.ingest(input);
  }

  /** A built pipeline means an outbox: registry change events fan out through it from here on. */
  connectAgentRegistryOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents">;
  }): void {
    this.#agentRegistryOutbox = OutboxAgentRegistryDelivery.create(processStore);
  }

  /** A built pipeline means an outbox: kill switch audit rows are recorded in it from here on. */
  connectKillSwitchAuditOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents">;
  }): void {
    this.#killSwitchAuditOutbox = OutboxKillSwitchAudit.create(processStore);
  }

  /** The kill switch audit intent's handler: one keyed AuditLogApi.record per intent. */
  recordKillSwitchAudit(intent: AuditLogIntent): Promise<void> {
    return recordKillSwitchAudit(this.dependencies.auditLog)(intent);
  }

  /** The registry delivery intent's handler: one WebhookApi.requestDelivery per intent. */
  requestAgentRegistryDelivery(
    intent: AgentRegistryDeliveryIntent,
    context: IntentContext,
  ): Promise<void> {
    return requestAgentRegistryDelivery(this.dependencies.webhooks)(intent, context);
  }

  /** The shadow alert intent's handler: one web push to one admin, on the governance project. */
  requestAgentRegistryAlert(
    intent: AgentRegistryAlertIntent,
    context: IntentContext,
  ): Promise<void> {
    return requestAgentRegistryAlert({
      notifications: this.dependencies.notifications,
      governanceProjectId: async (organizationId) =>
        (
          await this.tenantHistory.ensureInternal({
            organizationId,
            kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
          })
        ).id,
    })(intent, context);
  }

  /** A built pipeline means an outbox: endpoint deliveries are recorded in it from here on. */
  connectAnomalyAlertOutbox({
    processStore,
  }: {
    processStore: Pick<ProcessStore, "appendIntents">;
  }): void {
    this.#anomalyAlertOutbox = OutboxAnomalyAlertDelivery.create(processStore);
  }

  /** The delivery intent's handler: one WebhookApi.requestDelivery per recorded intent. */
  requestAnomalyAlertDelivery(
    intent: AnomalyAlertDeliveryIntent,
    context: IntentContext,
  ): Promise<void> {
    return requestAnomalyAlertDelivery(this.dependencies.webhooks)(intent, context);
  }

  /** Main's boot reconciliation (`pipelineSet.ts:132-150`): every source's schedule sent to its pull process. */
  reconcileIngestionPulls({
    findPullProcessKeys,
  }: {
    findPullProcessKeys: (input: { projectIds: string[] }) => Promise<string[]>;
  }): Promise<{ reconciled: number; failed: number }> {
    return this.pullLifecycle.reconcile({ findPullProcessKeys });
  }

  /** pulled_usage_processing per role; the worker hosts the rollup, its charges and the watch. */
  pulledUsagePipeline({
    participation,
  }: {
    participation: EventingParticipation;
  }): PulledUsageDefinition {
    const retention = this.tenantRetention();
    if (participation === "produce")
      return PulledUsageEventingAdapter.create({ retention }).build();
    const costRollup = GovernanceCostRollupFoldProjection.create({
      store: GovernanceCostRollupStore.create(this.repositories.costRollup),
      actorIds: {
        actorIdForRollupWrite: ({ tenantId, rawActorId }) =>
          this.erasureSuppression.actorIdForRollupWrite({
            tenantId,
            rawActorId,
            snapshot: this.suppressionSnapshot,
          }),
      },
    });
    const costCharges = GovernanceCostChargeMapProjection.create({
      store: this.repositories.costCharges,
      cells: costRollup,
    });
    const costRollupWatch = CostRollupWatchProcess.create(
      CostRollupDayComparerService.create({
        costRollup: this.repositories.costRollup,
        costCharges: this.repositories.costCharges,
      }),
    );
    // Main's PulledUsageLedgerProcess; gateway's budget ledger debits the priced fact it records.
    const ledger = PulledUsageLedgerProcess.create({
      pricing: {
        sendRecordPulledUsagePriced: (input) =>
          this.pulledUsageSender("recordPulledUsagePriced").send(input),
      },
      retraction: {
        sendRetractPulledUsage: (input) => this.pulledUsageSender("retractPulledUsage").send(input),
        retractionEnabled: (organizationId) =>
          this.dependencies.featureFlags.isEnabled("release_pulled_usage_retraction_enabled", {
            kind: "organization",
            organizationId,
          }),
      },
    });
    return PulledUsageEventingAdapter.create({
      ledger,
      costRollup,
      costCharges,
      costRollupWatch,
      retention,
    }).build();
  }

  /** Each tenant's retention, which the pull and usage event rows are stamped with. */
  private tenantRetention(): RetentionPolicyResolver {
    return {
      resolve: (tenantId) =>
        this.dependencies.retention.getResolvedForProject({ projectId: tenantId }),
    };
  }

  connectPulledUsage(commands: EventingSenders): void {
    this.pulledUsageCommands = commands;
  }

  connectIngestionSourceFacts(senders: IngestionSourceFactSenders): void {
    this.ingestionSourceFacts.connect(senders);
  }

  connectCodingAssistantBilling(commands: EventingSenders): void {
    this.codingAssistantBillingCommands = commands;
  }

  private codingAssistantBillingSender(name: string) {
    const sender = this.codingAssistantBillingCommands?.[name];
    if (!sender) throw new Error(`coding_assistant_billing is not registered for ${name}`);
    return sender;
  }

  /** Main's `agentListingDispatcher`: no pull pipeline here is a named refusal. */
  private agentListingSender() {
    const sender = this.ingestionPullCommands?.["requestAgentsListing"];
    if (!sender) throw new AgentListingUnavailableError("event_sourcing_disabled");
    return sender;
  }

  private ingestionPullSender(name: string) {
    const sender = this.ingestionPullCommands?.[name];
    if (!sender) throw new Error(`ingestion_pull_processing is not registered for ${name}`);
    return sender;
  }

  private pulledUsageSender(name: string) {
    const sender = this.pulledUsageCommands?.[name];
    if (!sender) throw new Error(`pulled_usage_processing is not registered for ${name}`);
    return sender;
  }

  /** Main's `pipelineSet.ts:76-130`: the runner, its outcome senders late-bound, and the listings. */
  private ingestionPullProcess(): IngestionPullProcess {
    const { repositories, http, dependencies } = this;
    const diagnostics = IngestionPullLogService.create();
    const objects = governanceListingChannels.live.objectStore.create({ egress: this.pullEgress });
    const pullers = PullerRegistryService.create();
    pullers.register(HttpPollingPullerAdapter.create({ http, diagnostics }));
    const { deploymentAwsIdentity } = this;
    pullers.register(
      S3PollingPullerService.create({ objects, diagnostics, deploymentAwsIdentity }),
    );
    pullers.register(HttpCopilotStudioChannel.create({ http, vendorBases: this.vendorBases }));
    pullers.register(HttpCopilotStudioDataverseChannel.create(http, this.vendorBases));
    pullers.register(
      OpenAiComplianceReferencePullerService.create({
        objects,
        diagnostics,
        deploymentAwsIdentity,
      }),
    );
    pullers.register(OpenAiAdminPullerService.create(http, this.vendorBases));
    pullers.register(
      ClaudeComplianceReferencePullerAdapter.create({
        http,
        diagnostics,
        vendorBases: this.vendorBases,
      }),
    );
    pullers.register(AnthropicAdminPullerService.create(http, this.vendorBases));
    pullers.register(DatabricksGeniePullerService.create(http));
    pullers.register(
      SecurityLakePullerService.create({
        reader: SecurityLakeReaderService.create({
          queue: governanceListingChannels.live.securityLakeQueue.create({
            egress: this.pullEgress,
          }),
          objects,
          events: repositories.ocsfEvents,
        }),
        projects: { ensureInternal: (input) => this.tenantHistory.ensureInternal(input) },
      }),
    );
    const worker = IngestionPullWorkerService.create({
      sources: repositories.ingestionSources,
      registry: pullers,
      projects: {
        ensureInternal: (input) => this.tenantHistory.ensureInternal(input),
        findWithTeam: (id) => dependencies.projects.findWithTeam(id),
      },
      sink: this.ocsfPush,
      usageEntitlement: {
        isEnabled: (organizationId) =>
          dependencies.featureFlags.isEnabled("release_pulled_usage_cost_enabled", {
            kind: "organization",
            organizationId,
          }),
      },
      usageRecords: PulledUsageRecordService.create(
        PulledUsagePricingService.create({ rate: ratePulledUsage }),
      ),
      suppression: this.erasureSuppression,
      discovery: PersonDiscoveryService.create({ people: this.repositories.discoveredPeople }),
      unpricedWindows: this.repositories.ingestionSources,
      departmentSync: DirectoryDepartmentSyncService.create({
        departments: this.departments,
        matcher: this.identityMatches,
        discoveredPeople: this.repositories.discoveredPeople,
        matches: this.repositories.identityMatches,
        organizations: dependencies.organizations,
      }),
      // Main `presets.ts:1566-1576`: proof before guesses, the order the engine spec fixes.
      identityMatch: {
        runFor: async ({ organizationId }) => {
          await this.identityMatches.linkProvenMatches({ organizationId });
          await this.identityMatchSuggestions.recompute({ organizationId });
        },
      },
      diagnostics,
      traceIngestion: {
        ingest: async ({ projectId, request }) => {
          const result = await dependencies.traces.otlpTraces({
            tenantId: projectId,
            traceRequest: request,
          });
          return {
            rejectedSpans: result.rejectedSpans ?? 0,
            ingestionFailures: result.ingestionFailures ?? 0,
            ...(result.ingestionFailureMessage
              ? { ingestionFailureMessage: result.ingestionFailureMessage }
              : {}),
          };
        },
      },
    });
    const pulledUsage: PulledUsageDispatcher = {
      recordPulledUsage: (input) => this.pulledUsageSender("recordPulledUsage").send(input),
    };
    const listing = IngestionPullListingService.create({
      sources: repositories.ingestionSources,
      agents: this.agentDiscovery,
      people: this.personListing,
      outcomes: {
        agentsListed: (input) => this.ingestionPullSender("recordAgentsListed").send(input),
        agentsListingRefused: (input) =>
          this.ingestionPullSender("recordAgentsListingRefused").send(input),
        peopleListed: (input) => this.ingestionPullSender("recordPeopleListed").send(input),
        peopleListingRefused: (input) =>
          this.ingestionPullSender("recordPeopleListingRefused").send(input),
      },
    });
    return IngestionPullProcess.create({
      schedule: { nextRunAt: nextIngestionPullRunAt },
      execution: IngestionPullService.create({
        projects: dependencies.projects,
        runPort: { run: (input) => worker.run({ ...input, pulledUsage }) },
        outcomePort: {
          completed: (input) => this.ingestionPullSender("recordRunCompleted").send(input),
          failed: (input) => this.ingestionPullSender("recordRunFailed").send(input),
          skipped: (input) => this.ingestionPullSender("recordRunSkipped").send(input),
        },
        metrics: IngestionPullMetricsService.create(),
        scheduledListing: listing,
      }),
      listing,
    });
  }

  cliAccess(): GovernanceCliAccessApi {
    return this.cliAccessService;
  }

  /** Everything `/api/auth/cli` hands back or mints. */
  cliCredentials(): GovernanceCliCredentialApi {
    return this.cliCredentialService;
  }

  /** The Activity Monitor reads, each with its ownership proof. */
  cliActivity(): GovernanceCliActivityApi {
    return this.cliActivityService;
  }

  cliBudgetStatus(input: GovernanceCliRequest): Promise<GovernanceCliBudgetStatusAnswer> {
    return this.cliService.budgetStatus(input);
  }

  cliBootstrapRead(input: GovernanceCliRequest): Promise<GovernanceCliBootstrapAnswer> {
    return this.cliService.bootstrap(input);
  }

  cliBudgetOverview(input: GovernanceCliRequest): Promise<GovernanceCliBudgetOverviewAnswer> {
    return this.cliService.budgetOverview(input);
  }

  cliPersonalProject(input: GovernanceCliRequest): Promise<GovernanceCliPersonalProjectAnswer> {
    return this.cliService.personalProject(input);
  }

  cliVirtualKey(input: GovernanceCliRawRequest): Promise<GovernanceCliVirtualKeyAnswer> {
    return this.cliService.virtualKey(input);
  }

  cliIngestionSources(
    input: GovernanceCliSourcesRequest,
  ): Promise<GovernanceCliIngestionSourcesAnswer> {
    return this.cliService.ingestionSources(input);
  }

  cliIngestionSourceEvents(
    input: GovernanceCliSourceEventsRequest,
  ): Promise<GovernanceCliIngestionSourceEventsAnswer> {
    return this.cliService.ingestionSourceEvents(input);
  }

  cliIngestionSourceHealth(
    input: GovernanceCliSourceRequest,
  ): Promise<GovernanceCliIngestionSourceHealthAnswer> {
    return this.cliService.ingestionSourceHealth(input);
  }

  cliGovernanceStatus(input: GovernanceCliRequest): Promise<GovernanceCliGovernanceStatusAnswer> {
    return this.cliService.governanceStatus(input);
  }

  cliIngestionTemplates(
    input: GovernanceCliRequest,
  ): Promise<GovernanceCliIngestionTemplatesAnswer> {
    return this.cliService.ingestionTemplates(input);
  }

  cliIngestionKey(input: GovernanceCliRawRequest): Promise<GovernanceCliIngestionKeyAnswer> {
    return this.cliService.ingestionKey(input);
  }

  cliIngestionKeys(input: GovernanceCliRequest): Promise<GovernanceCliIngestionKeysAnswer> {
    return this.cliService.ingestionKeys(input);
  }

  cliIngestionKeyState(
    input: GovernanceCliKeyLookupRequest,
  ): Promise<GovernanceCliIngestionKeyStateAnswer> {
    return this.cliService.ingestionKeyState(input);
  }

  // ── The push-mode ingestion receivers ─────────────────────────────────────

  ingestOtlpTraces(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse> {
    return this.ingestService.receiveOtlpTraces(input);
  }

  ingestWebhook(input: GovernanceIngestWebhookInput): Promise<GovernanceIngestResponse> {
    return this.ingestService.receiveWebhook(input);
  }

  ingestOtlpLogs(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse> {
    return this.ingestService.receiveOtlpLogs(input);
  }

  isSourceBilled(input: { organizationId: string; sourceType: string }): Promise<boolean> {
    return this.costAttributionPolicy.isSourceBilled(input);
  }

  ingestOtlpMetrics(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse> {
    return this.ingestService.receiveOtlpMetrics(input);
  }

  // ── Ingestion templates ───────────────────────────────────────────────────

  /** The templates a member of this project's organization may pick from. */
  async listIngestionTemplatesForMember(scope: {
    projectId: string;
  }): Promise<IngestionTemplate[]> {
    const organizationId = await this.organizationOf(scope.projectId);
    return this.templates.listForUser({ organizationId });
  }

  /** The same union, with the canonical OTTL source on every row. */
  async listIngestionTemplatesForAdmin(scope: { projectId: string }): Promise<IngestionTemplate[]> {
    const organizationId = await this.organizationOf(scope.projectId);
    return this.templates.listForOrgAdmin({ organizationId });
  }

  /** One template, scoped to the project's organization. */
  async getIngestionTemplate(input: { projectId: string; id: string }): Promise<IngestionTemplate> {
    const organizationId = await this.organizationOf(input.projectId);
    return this.templates.getByIdForOrg({
      id: input.id,
      organizationId,
    });
  }

  /**
   * Creates an org-authored template, attributed to the caller who asked.
   *
   * The attribution is here rather than in the door because "who authored this
   * template" is a property of the act, not of the transport it arrived over,
   * and a door stamping it for itself is a chance to stamp it differently or
   * not at all.
   */
  async createIngestionTemplate(
    input: {
      sourceType: string;
      displayName: string;
      description?: string | null;
      iconAsset?: string | null;
      credentialSchema?: string | null;
      ottlRules?: string;
    },
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate> {
    const organizationId = await this.organizationOf(by.projectId);
    return this.templates.createOrgTemplate({
      organizationId,
      callerUserId: attributedUserId(by),
      sourceType: input.sourceType,
      displayName: input.displayName,
      description: input.description ?? null,
      iconAsset: input.iconAsset ?? null,
      credentialSchema: input.credentialSchema ?? null,
      ottlRules: input.ottlRules,
      surface: by.surface,
    });
  }

  /** Replaces a template's OTTL, attributed to the caller who asked. */
  async updateIngestionTemplateOttlRules(
    input: { id: string; ottlRules: string },
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate> {
    const organizationId = await this.organizationOf(by.projectId);
    return this.templates.updateOttlRules({
      organizationId,
      callerUserId: attributedUserId(by),
      id: input.id,
      ottlRules: input.ottlRules,
      surface: by.surface,
    });
  }

  /** Soft-archives an org-authored template, attributed to the caller. */
  async archiveIngestionTemplate(
    input: { id: string },
    by: GovernanceProjectCaller,
  ): Promise<void> {
    const organizationId = await this.organizationOf(by.projectId);
    await this.templates.archiveOrgTemplate({
      organizationId,
      callerUserId: attributedUserId(by),
      id: input.id,
      surface: by.surface,
    });
  }

  /** Forks a platform template into the caller's organization. */
  async cloneIngestionTemplate(
    input: { sourceTemplateId: string },
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate> {
    const organizationId = await this.organizationOf(by.projectId);
    return this.templates.cloneFromPlatform({
      organizationId,
      callerUserId: attributedUserId(by),
      sourceTemplateId: input.sourceTemplateId,
      surface: by.surface,
    });
  }

  // ── The governance overview: setup state, OCSF export (Enterprise), quarantine fill ──

  // ── Ingestion sources (main `ingestionSources.ts`) ──────────────────────

  ingestionSourceList(input: { organizationId: string }): Promise<IngestionSourceDto[]> {
    return this.sourceReads.list(input.organizationId);
  }

  ingestionSourceGet(input: { id: string; organizationId: string }): Promise<IngestionSourceDto> {
    return this.sourceReads.get(input);
  }

  async ingestionSourceCreate(
    input: IngestionSourceCreateInput & { actorUserId: string },
  ): Promise<{ source: IngestionSourceDto; ingestSecret: string | null }> {
    await this.ingestionSources.assertGenericallyManaged(input);
    const created = await this.ingestionSources.createSource(input);
    return {
      source: await this.sourceReads.present(created.source),
      ingestSecret: created.ingestSecret,
    };
  }

  async ingestionSourceUpdate(input: IngestionSourceUpdateInput): Promise<IngestionSourceDto> {
    await this.ingestionSources.assertGenericallyManaged(input);
    return this.sourceReads.present(await this.ingestionSources.updateSource(input));
  }

  securityLakeSourceCreate(
    input: SecurityLakeSourceCreateInput & { organizationId: string; actorUserId: string | null },
  ): Promise<SecurityLakeSource> {
    return this.securityLakeSources.create(input);
  }

  securityLakeSourceUpdate(
    input: SecurityLakeSourceUpdateInput & { id: string; organizationId: string },
  ): Promise<SecurityLakeSource> {
    return this.securityLakeSources.update(input);
  }

  securityLakeSourceGet(input: {
    id: string;
    organizationId: string;
  }): Promise<SecurityLakeSource> {
    return this.securityLakeSources.get(input);
  }

  securityLakeSourceTest(
    input: SecurityLakeConnectionTestInput & { id: string; organizationId: string },
  ): Promise<SecurityLakeConnectionTest> {
    return this.securityLakeSources.testConnection(input);
  }

  securityLakeSourceHealth(input: {
    id: string;
    organizationId: string;
  }): Promise<SecurityLakeSourceHealth> {
    return this.securityLakeSources.health(input);
  }

  securityLakeCallersWithoutTraces(input: {
    organizationId: string;
  }): Promise<SecurityLakeCallers> {
    return this.securityLakeCallers.withoutTraces(input);
  }

  async ingestionSourceRotateSecret(input: {
    id: string;
    organizationId: string;
    impersonatorId?: string | undefined;
  }): Promise<{ source: IngestionSourceDto; ingestSecret: string }> {
    const { impersonatorId, ...rotate } = input;
    // An operator acting as a member holds no grant to issue credentials as them (F05).
    if (impersonatorId) {
      throw new ImpersonationCannotMintCredentialError();
    }
    const rotated = await this.ingestionSources.rotateSecret(rotate);
    return {
      source: await this.sourceReads.present(rotated.source),
      ingestSecret: rotated.ingestSecret,
    };
  }

  async ingestionSourceArchive(input: {
    id: string;
    organizationId: string;
  }): Promise<IngestionSourceDto> {
    return this.sourceReads.present(await this.ingestionSources.archive(input));
  }

  ingestionSourceValidateOttl(input: { statements: string[] }): Promise<OttlValidationResult> {
    return this.ottl.validate(input.statements);
  }

  ingestionSourceTestAgentListing({
    organizationId,
    sourceType,
    config,
    credentials,
  }: TestAgentListingInput): Promise<TestAgentListingResult> {
    return this.agentDiscovery.testListingForConfig({
      organizationId,
      sourceType,
      config,
      credentials: credentials ?? {},
    });
  }

  ingestionSourceTestAgentListingForSource({
    organizationId,
    sourceId,
  }: {
    organizationId: string;
    sourceId: string;
  }): Promise<TestAgentListingResult> {
    return this.agentDiscovery.testListingForSource({
      organizationId,
      ingestionSourceId: sourceId,
    });
  }

  ingestionSourceOttlStarter({ sourceType }: { sourceType: string }): OttlStarterTemplate {
    return {
      enabled: isOttlEnabledSourceType(sourceType),
      statements: [...getStarterTemplate(sourceType)],
      enabledSourceTypes: [...OTTL_ENABLED_SOURCE_TYPES],
    };
  }

  governanceResolveHome(
    input: { organizationId: string },
    by: { id: string },
  ): Promise<PersonaResolution> {
    return this.personaHome.resolve({ organizationId: input.organizationId, userId: by.id });
  }

  async governanceSetupState(input: { organizationId: string }): Promise<GovernanceSetupState> {
    return this.setupState.resolve(input.organizationId);
  }

  async governanceOcsfExport(
    input: GovernanceOcsfExportInput,
    by: EntitlementOperator,
  ): Promise<GovernanceOcsfExportPage> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "OCSF_EXPORT",
    });
    return this.ocsfExport.list(input);
  }

  async governanceQuarantineFillStats(input: QuarantineFillInput): Promise<QuarantineFillStats> {
    return this.quarantineFill.evaluate(input);
  }

  async governanceRecordWorkspaceView(
    input: RecordWorkspaceViewInput,
  ): Promise<RecordWorkspaceViewResult> {
    return this.workspaceViews.recordView(input);
  }

  /** A view recorded from a fact: the fact's time is the window's clock, so redelivery writes nothing. */
  async governanceAuditWorkspaceView({
    view,
    occurredAt,
  }: {
    view: RecordWorkspaceViewInput;
    occurredAt: number;
  }): Promise<RecordWorkspaceViewResult> {
    return this.workspaceViews.recordView(view, { occurredAt });
  }

  registerMcpTools(input: GovernanceMcpSessionTools): Promise<void> {
    return this.mcpTools.register(input);
  }

  // ── Personal ingestion keys: the caller's own /me trace-ingest keys ──

  async ingestionKeyList(input: {
    organizationId: string;
    userId: string;
  }): Promise<PersonalIngestionKeyListing[]> {
    return this.ingestionKeys.list(input);
  }

  async ingestionKeyInstall(
    input: PersonalIngestionKeyMint & { impersonatorId?: string | undefined },
  ): Promise<IssuedIngestionKey> {
    const { impersonatorId, ...mint } = input;
    refuseImpersonatedKeyMint({ impersonatorId });
    return this.ingestionKeys.install(mint);
  }

  async ingestionKeyRotate(
    input: PersonalIngestionKeyMint & { impersonatorId?: string | undefined },
  ): Promise<RotatedIngestionKey> {
    const { impersonatorId, ...mint } = input;
    refuseImpersonatedKeyMint({ impersonatorId });
    return this.ingestionKeys.rotate(mint);
  }

  async ingestionKeyRevoke(input: {
    organizationId: string;
    userId: string;
    apiKeyId: string;
    surface?: GovernanceCallSurface;
  }): Promise<void> {
    return this.ingestionKeys.revoke(input);
  }

  async sessionPolicyGet(input: {
    organizationId: string;
  }): Promise<OrganizationSessionPolicyShape> {
    return this.sessionPolicy.get(input);
  }

  async sessionPolicySetMaxDuration(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<SessionCeilingApplied> {
    return this.sessionPolicy.setMaxDuration(input);
  }

  governanceAgentsSyncSources(input: {
    organizationId: string;
  }): Promise<AgentSyncSourceListing[]> {
    return this.agentSync.listableSourcesWithLastListing(input);
  }

  /** Main resolved the pull pipeline before reading a source, so its absence refuses even with nothing to list. */
  async governanceAgentsRequestListing(input: {
    organizationId: string;
  }): Promise<AgentListingRequestResult> {
    this.agentListingSender();
    return this.agentSync.requestListing(input);
  }

  /** An agent's lifecycle fact: its project's organisation is reconciled (worker only). */
  async reconcileAgentRegistryForProject({ projectId }: { projectId: string }): Promise<void> {
    const organizationId = await this.dependencies.projects.getOrganizationId(projectId);
    await this.agentRegistry.reconcileOrganization({ organizationId });
  }

  /** The scheduled traffic pass: the organisations the registry holds, or a walk over every one. */
  reconcileAgentRegistryTraffic(
    input: AgentRegistryTrafficPass = {},
  ): Promise<{ organizations: number; complete: boolean }> {
    return this.agentRegistry.reconcileTraffic(input);
  }

  listRegistryAgents(input: {
    organizationId: string;
    reader: GovernanceReader;
    limit: number;
    cursor?: string;
    updatedSince?: string;
    status?: AgentRegistryStatus;
    posture?: AgentRegistryPosture;
  }): Promise<AgentRegistryPage> {
    return this.agentRegistryReads.listEntries(input);
  }

  getRegistrySettings(input: { organizationId: string }): Promise<AgentRegistrySettings> {
    return this.agentRegistrySettings.get(input);
  }

  saveRegistrySettings(input: {
    organizationId: string;
    dormantAfterDays: number;
  }): Promise<AgentRegistrySettings> {
    return this.agentRegistrySettings.save(input);
  }

  getRegistryAgent(input: {
    organizationId: string;
    reader: GovernanceReader;
    id: string;
  }): Promise<AgentRegistryEntry> {
    return this.agentRegistryReads.getEntry(input);
  }

  listRegistryAgentVersions(input: {
    organizationId: string;
    reader: GovernanceReader;
    id: string;
    cursor?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage> {
    return this.agentRegistryReads.listVersions(input);
  }

  listRegistryEvents(input: {
    organizationId: string;
    reader: GovernanceReader;
    after?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage> {
    return this.agentRegistryReads.listEvents({
      organizationId: input.organizationId,
      reader: input.reader,
      limit: input.limit,
      ...(input.after ? { cursor: input.after } : {}),
    });
  }

  getRegistryArdManifest(input: {
    organizationId: string;
    reader: GovernanceReader;
  }): Promise<ArdManifest> {
    return this.agentRegistryReads.ardManifest(input);
  }

  searchRegistryArd(input: {
    organizationId: string;
    reader: GovernanceReader;
    request: ArdSearchRequest;
  }): Promise<ArdSearchResponse> {
    return this.agentRegistryReads.ardSearch(input);
  }

  // ── The agent kill switch (specs/agent-kill-switch.feature) ──────────────

  findAgentKillSwitchSummaries(input: {
    organizationId: string;
  }): Promise<AgentKillSwitchSummary[]> {
    return this.agentStops.findSummaries(input);
  }

  findPendingAgentStops(input: { organizationId: string }): Promise<AgentStopView[]> {
    return this.agentStops.findPendingApprovals(input);
  }

  getAgentStopPlan(input: { organizationId: string; agentId: string }): Promise<AgentStopPlan> {
    return this.agentStopPlans.getPlan(input);
  }

  async setAgentStopPlan(input: {
    organizationId: string;
    agentId: string;
    targets: readonly AgentStopTarget[];
    expectedVersion?: number;
    caller: AgentStopCaller;
  }): Promise<AgentStopPlan> {
    return this.agentStops.setPlan(input);
  }

  findAwsConnections(input: { organizationId: string }): Promise<AwsConnectionView[]> {
    return this.awsConnections.findConnections(input);
  }

  createAwsConnection(input: {
    organizationId: string;
    connection: AwsConnectionInput;
    userId: string | null;
    impersonatorId?: string;
  }): Promise<AwsConnectionView> {
    return this.awsConnections.createConnection(input);
  }

  deleteAwsConnection(input: {
    organizationId: string;
    connectionId: string;
    userId: string | null;
    impersonatorId?: string;
  }): Promise<{ deleted: boolean }> {
    return this.awsConnections.deleteConnection(input);
  }

  requestAgentStop(input: {
    organizationId: string;
    agentId: string;
    reason: string;
    severity: AgentStopSeverity;
    expectedTargetIds?: readonly string[];
    caller: AgentStopCaller;
  }): Promise<AgentStopView> {
    return this.agentStops.requestStop(input);
  }

  approveAgentStop(input: {
    organizationId: string;
    stopId: string;
    note?: string;
    expectedTargetIds?: readonly string[];
    caller: AgentStopCaller;
  }): Promise<AgentStopView> {
    return this.agentStops.approveStop(input);
  }

  denyAgentStop(input: {
    organizationId: string;
    stopId: string;
    note?: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView> {
    return this.agentStops.denyStop(input);
  }

  restoreAgentStop(input: {
    organizationId: string;
    stopId: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView> {
    return this.agentStops.restore(input);
  }

  retryAgentStop(input: {
    organizationId: string;
    stopId: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView> {
    return this.agentStops.retryStop(input);
  }

  getLatestAgentStop(input: { organizationId: string; agentId: string }): Promise<AgentStopView> {
    return this.agentStops.getLatestStop(input);
  }

  listAgentStops(input: {
    organizationId: string;
    statuses?: readonly AgentStopStatus[];
    limit: number;
    cursor?: string;
  }): Promise<AgentStopPage> {
    return this.agentStops.listStops(input);
  }

  governanceAgentsList(input: {
    organizationId: string;
    reader: GovernanceReader;
  }): Promise<GovernanceAgentRow[]> {
    return this.agentsScreen.listAgents(input);
  }

  // ── Governance cost (main's governanceCost router, Enterprise-gated per organization) ──

  async governanceCostSummary(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostSummary> {
    await this.assertGovernanceCost(input.organizationId, by);
    return this.costSummary.summary(input);
  }

  async governanceCostDailyByProvider(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostProviderDayBreakdown> {
    await this.assertGovernanceCost(input.organizationId, by);
    return this.costBreakdown.dailyByProvider(input);
  }

  async governanceCostSpendByModel(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostModelBreakdown> {
    await this.assertGovernanceCost(input.organizationId, by);
    return this.costBreakdown.spendByModel(input);
  }

  async governanceCostPeriodRecords(
    input: GovernanceCostPeriodRecordsInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostDayRecords> {
    await this.assertGovernanceCost(input.organizationId, by);
    return this.costBreakdown.periodRecords(input);
  }

  async governanceCostSpenders(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceSpenderBreakdown> {
    await this.assertGovernanceCost(input.organizationId, by);
    return this.costBreakdown.spenderBreakdown(input);
  }

  private assertGovernanceCost(organizationId: string, by: EntitlementOperator): Promise<void> {
    return this.planGate.assertEnterprise({ organizationId, by, feature: "GOVERNANCE_COST" });
  }

  governancePeopleList(input: { organizationId: string }): Promise<PeopleScreenPerson[]> {
    return this.people.listPeople(input);
  }

  governancePeopleSuggestions(input: {
    organizationId: string;
  }): Promise<PeopleScreenSuggestion[]> {
    return this.people.listSuggestions(input);
  }

  governancePeopleRunMatch(input: { organizationId: string }): Promise<IdentityMatchRun> {
    return this.identityMatches.linkProvenMatches(input);
  }

  governancePeopleConfirmSuggestion(input: {
    organizationId: string;
    suggestionId: string;
  }): Promise<IdentityMatchConfirmed> {
    return this.identityMatches.confirmSuggestion(input);
  }

  // ── Personal web sessions: the caller's own browsers, which auth owns ──

  async personalWebSessionList(input: {
    userId: string;
    currentSessionId?: string | undefined;
  }): Promise<BrowserSessionInventoryEntry[]> {
    return [...(await this.dependencies.auth.listBrowserSessions(input))];
  }

  personalWebSessionEnd(input: {
    userId: string;
    sessionId: string;
    currentSessionId?: string | undefined;
  }): Promise<{ ended: number }> {
    return this.dependencies.auth.endBrowserSession(input);
  }

  personalWebSessionsEndForIdentifier(input: {
    userId: string;
    identifierId: string;
  }): Promise<{ ended: number }> {
    return this.dependencies.auth.endBrowserSessionsForIdentifier(input);
  }

  // ── Personal CLI sessions: the caller's own devices, answered for their user id alone ──

  async cliSessionListForUser(input: CliUserInput): Promise<CliSessionCard[]> {
    const sessions = await this.cliSessions.listForUser(input);
    return sessions.map(
      ({
        tokenKeys: _tokenKeys,
        organizationId: _organizationId,
        loginKeys: _loginKeys,
        ...card
      }) => card,
    );
  }

  async cliSessionRevoke(input: RevokeCliSessionInput): Promise<CliSessionRevocation> {
    return { ok: true, ...(await this.cliSessions.revokeSession(input)) };
  }

  async cliSessionRevokeAll(input: CliUserInput): Promise<CliSessionRevocation> {
    return { ok: true, ...(await this.cliSessions.revokeAllSessions(input)) };
  }

  // ── Anomaly rules: Enterprise-only, refused per organization as main's gate did ──

  async anomalyRuleList(
    input: { organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule[]> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "ANOMALY_RULES",
    });
    const rules = await this.anomalyRules.list(input.organizationId);
    return rules.map((rule) => this.anomalyRules.forReader(rule));
  }

  async anomalyRuleGetById(
    input: { id: string; organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "ANOMALY_RULES",
    });
    return this.anomalyRules.forReader(await this.anomalyRules.getById(input));
  }

  async anomalyRuleCreate(
    input: CreateAnomalyRuleInput,
    by: EntitlementOperator,
  ): Promise<AnomalyRule> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "ANOMALY_RULES",
    });
    const created = await this.anomalyRules.createRule(input).catch((error: unknown) => {
      throw this.anomalyRuleConfigError(error, input.ruleType);
    });
    return this.anomalyRules.forReader(created);
  }

  async anomalyRuleUpdate(
    input: UpdateAnomalyRuleInput,
    by: EntitlementOperator,
  ): Promise<AnomalyRule> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "ANOMALY_RULES",
    });
    const updated = await this.anomalyRules.updateRule(input).catch((error: unknown) => {
      throw this.anomalyRuleConfigError(error, input.ruleType);
    });
    return this.anomalyRules.forReader(updated);
  }

  async anomalyRuleArchive(
    input: { id: string; organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule> {
    await this.planGate.assertEnterprise({
      organizationId: input.organizationId,
      by,
      feature: "ANOMALY_RULES",
    });
    return this.anomalyRules.forReader(await this.anomalyRules.archive(input));
  }

  /** A config that fails its schema is main's handled complaint; any other failure passes through. */
  private anomalyRuleConfigError(error: unknown, ruleType?: string): unknown {
    if (!isZodLikeError(error)) return error;
    const complaint = anomalyRuleConfigComplaint({ issues: error.issues, ruleType });
    return new ValidationError(complaint, { meta: { formErrors: [complaint] } });
  }

  // ── The activity monitor: Enterprise-only, refused per organization as main's gate did ──

  async activitySummary(
    input: ActivityMonitorWindowQuery,
    by: EntitlementOperator,
  ): Promise<ActivityMonitorSummary> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.summary(input);
  }

  async activitySpendByUser(
    input: ActivityMonitorPagedWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByUserRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.spendByUser(input);
  }

  async activitySpendByTeam(
    input: ActivityMonitorPagedWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByTeamRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.spendByTeam(input);
  }

  async activitySpendByDepartment(
    input: ActivityMonitorWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByDepartmentRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.spendByDepartment(input);
  }

  async activitySpendOverTime(
    input: ActivityMonitorWindowQuery & { groupBy: SpendOverTimeGroupBy },
    by: EntitlementOperator,
  ): Promise<SpendOverTimeResult> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.spendOverTime(input);
  }

  async activityRecentAnomalies(
    input: { organizationId: string; limit: number },
    by: EntitlementOperator,
  ): Promise<RecentAnomalyRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.recentAnomalies(input);
  }

  async activityIngestionSourcesHealth(
    input: { organizationId: string },
    by: EntitlementOperator,
  ): Promise<IngestionSourceHealthRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.ingestionSourcesHealth(input);
  }

  async activityEventsForSource(
    input: { organizationId: string; sourceId: string; limit: number; beforeIso?: string },
    by: EntitlementOperator,
  ): Promise<ActivityEventDetailRow[]> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.eventsForSource(input);
  }

  async activitySourceHealthMetrics(
    input: { organizationId: string; sourceId: string },
    by: EntitlementOperator,
  ): Promise<SourceHealthMetrics> {
    await this.assertActivityMonitor(input.organizationId, by);
    return this.activityMonitor.sourceHealthMetrics(input);
  }

  private assertActivityMonitor(organizationId: string, by: EntitlementOperator): Promise<void> {
    return this.planGate.assertEnterprise({ organizationId, by, feature: "ACTIVITY_MONITOR" });
  }

  // ── The AI tools catalogue (the console's tRPC) ──────────────────────────

  aiToolListForUser(input: AiToolMemberInput): Promise<AiToolEntry[]> {
    return this.aiTools.findForMember(input);
  }

  async aiToolProviderAvailability(
    input: AiToolMemberInput,
  ): Promise<{ configuredProviders: string[] }> {
    return { configuredProviders: await this.aiTools.listConfiguredProvidersForUser(input) };
  }

  aiToolClaudeCodeOtlpEndpoint(
    input: AiToolOrganizationInput,
  ): Promise<{ endpoint: string | null }> {
    return this.aiTools.findClaudeCodeOtlpEndpoint(input);
  }

  aiToolListForAdmin(input: AiToolOrganizationInput): Promise<AiToolEntry[]> {
    return this.aiTools.listForAdmin(input);
  }

  aiToolGetById(input: FindAiToolEntryInput): Promise<AiToolEntry> {
    return this.aiTools.getById(input);
  }

  aiToolCreate(input: CreateAiToolEntryInput): Promise<AiToolEntry> {
    return this.aiTools.create(input);
  }

  aiToolUpdate(input: UpdateAiToolEntryInput): Promise<AiToolEntry> {
    return this.aiTools.update(input);
  }

  aiToolRemove(input: FindAiToolEntryInput): Promise<AiToolEntry> {
    return this.aiTools.remove(input);
  }

  aiToolSeedStarterPack(
    input: SeedAiToolStarterPackInput,
  ): Promise<{ created: number; updated: number; skipped: number }> {
    return this.aiTools.seedStarterPack(input);
  }

  /** Organization creation seeds the starter set, as main's onboarding did; ungated like main. */
  aiToolEnsureDefaultCatalog(
    input: AiToolOrganizationInput,
  ): Promise<{ hasSeeded: boolean; created: number }> {
    return this.aiTools.ensureDefaultCatalog(input);
  }

  aiToolStarterPackCatalog(): AiToolStarterTileChoice[] {
    return DefaultGovernanceAiToolCatalogService.listStarterPackTiles();
  }

  aiToolListProviderOptionsForAdmin(
    input: AiToolOrganizationInput,
  ): Promise<AiToolProviderOption[]> {
    return this.aiTools.listProviderOptionsForAdmin(input);
  }

  aiToolListRoutingPolicyOptionsForAdmin(
    input: AiToolOrganizationInput,
  ): Promise<{ id: string; name: string }[]> {
    return this.aiTools.listRoutingPolicyOptionsForAdmin(input);
  }

  aiToolReorder(input: ReorderAiToolEntriesInput): Promise<void> {
    return this.aiTools.reorder(input);
  }

  // ── Ingestion templates, organization-keyed (the console's tRPC) ──────────

  templateListForUser(input: { organizationId: string }): Promise<IngestionTemplate[]> {
    return this.templates.listForUser(input);
  }

  templateListForOrgAdmin(input: { organizationId: string }): Promise<IngestionTemplate[]> {
    return this.templates.listForOrgAdmin(input);
  }

  templateGetByIdForMember(input: {
    id: string;
    organizationId: string;
  }): Promise<IngestionTemplate> {
    return this.templates.getByIdForMember(input);
  }

  /** An `otlp_token` credential is the default one, so it is stored as none, as on main. */
  templateCreateOrg(input: CreateIngestionTemplateInput): Promise<IngestionTemplate> {
    return this.templates.createOrgTemplate({
      ...input,
      description: input.description ?? null,
      iconAsset: input.iconAsset ?? null,
      credentialSchema:
        input.credentialSchema === "otlp_token" ? null : (input.credentialSchema ?? null),
    });
  }

  templateUpdateOttlRules(input: UpdateIngestionTemplateOttlInput): Promise<IngestionTemplate> {
    return this.templates.updateOttlRules(input);
  }

  templateArchiveOrg(input: ArchiveIngestionTemplateInput): Promise<void> {
    return this.templates.archiveOrgTemplate(input);
  }

  templateCloneFromPlatform(input: CloneIngestionTemplateInput): Promise<IngestionTemplate> {
    return this.templates.cloneFromPlatform(input);
  }

  // ── Departments ────────────────────────────────────────────────────────────

  departmentList(input: { organizationId: string }): Promise<Department[]> {
    return this.departments.getAll(input);
  }

  async departmentAssignments(input: {
    organizationId: string;
    callerUserId: string | null;
  }): Promise<DepartmentAssignments> {
    const { organizationId, callerUserId } = input;
    const callerOrganizationRole = callerUserId
      ? await this.dependencies.organizations
          .getMember({ organizationId, userId: callerUserId })
          .then((member) => member.role)
          .catch((error: unknown) => {
            if (error instanceof MemberNotFoundError) return null;
            throw error;
          })
      : null;
    return this.departments.getAssignments({ organizationId, callerOrganizationRole });
  }

  departmentCreate(input: { organizationId: string; name: string }): Promise<Department> {
    return this.departments.create(input);
  }

  departmentRename(input: {
    id: string;
    organizationId: string;
    name: string;
  }): Promise<Department> {
    return this.departments.rename(input);
  }

  departmentArchive(input: { id: string; organizationId: string }): Promise<void> {
    return this.departments.archive(input);
  }

  departmentAssignTeam(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<void> {
    return this.departments.assignTeam(input);
  }

  departmentAssignProject(input: {
    organizationId: string;
    projectId: string;
    departmentId: string | null;
  }): Promise<void> {
    return this.departments.assignProject(input);
  }

  /** Finds a department by name, or creates it, for SCIM cost-center sync. */
  async departmentResolveByNameOrCreate(input: {
    organizationId: string;
    name: string;
  }): Promise<Department> {
    return this.departments.resolveByNameOrCreate(input);
  }

  /** Assigns (or clears) a member's department, for SCIM cost-center sync. */
  async departmentAssignUser(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<void> {
    return this.departments.assignUser(input);
  }

  // ── Personal virtual keys ─────────────────────────────────────────────────

  // ── The member's own dashboard ────────────────────────────────────────────

  /**
   * Whether the caller belongs to this organization at all.
   *
   * Answered rather than enforced because the /me door re-checks membership
   * after `organization:view` and sends its own refusal: the permission says
   * the caller may act on an organization, this says the one they named is
   * theirs, which is what keeps a personal rollup inside their own tenant.
   */
  isOrganizationMember(input: { organizationId: string; userId: string }): Promise<boolean> {
    return this.dependencies.organizations.isMember(input);
  }

  /**
   * One person's own usage against a tenant the caller has already resolved:
   * the totals, the per-day buckets, and the split by model.
   */
  personalUsage(input: PersonalUsageQueryInput): Promise<PersonalUsageRollup> {
    return this.personalUsageDashboards.rollup(input);
  }

  /** `/api/me/usage`: the rollup one personal API key may read (`personal-usage-key.service.ts`). */
  getPersonalUsage(input: {
    projectId: string;
    credential: MePersonalCredential;
    window?: { startMs: number; endMs: number };
  }): Promise<MeUsage> {
    return this.personalUsageKeys.read(input);
  }

  /**
   * The same rollup for the caller's own /me screen, over the tenants their
   * traffic actually lands in. Zeros before their first request, so the page
   * renders rather than refusing; a caller outside the organization is refused.
   */
  async personalUsageDashboard(
    input: { organizationId: string; window?: PersonalUsageWindow },
    by: GovernanceCaller,
  ): Promise<PersonalUsageRollup> {
    const member = await this.isOrganizationMember({
      organizationId: input.organizationId,
      userId: by.id,
    });
    if (!member) throw new UserNotOrganizationMemberError(input.organizationId);

    return this.personalUsageDashboards.read({
      userId: by.id,
      organizationId: input.organizationId,
      window: input.window,
    });
  }

  /**
   * Every budget that binds the caller's own keys in this organization, each
   * labelled with its scope, most binding first.
   *
   * The caller is always the subject: a member reads their OWN overview, which
   * is why the user id comes from `by` rather than from the input. One source,
   * so the /me screen and the CLI's login epilogue can never report different
   * numbers for the same budget.
   */
  personalBudgetOverview(
    input: { organizationId: string; includeTopModels?: boolean },
    by: GovernanceCaller,
  ): Promise<GovernanceBudgetOverviewForUser> {
    return this.dependencies.gateway.budgetOverviewForUser({
      organizationId: input.organizationId,
      userId: by.id,
      includeTopModels: input.includeTopModels,
    });
  }

  /**
   * What the CLI's login-completion ceremony renders: the tools and providers
   * this organization publishes to the caller, and their monthly budget.
   */
  cliBootstrap(
    input: { organizationId: string },
    by: GovernanceCaller,
  ): Promise<CliBootstrapResult> {
    return this.cliBootstraps.resolve({ userId: by.id, organizationId: input.organizationId });
  }

  /**
   * The personal workspace behind a CH-side `actor` token, for the bird's-eye
   * "View their workspace" link on `/governance/users/[id]`. Every miss (the
   * token names nobody, the person is not in this organization, or they have no
   * personal workspace yet) answers one `undisclosed`, so the shape of the
   * answer never tells who else exists on the instance.
   */
  async getActorWorkspace(input: {
    organizationId: string;
    actor: string;
  }): Promise<GovernanceActorWorkspaceLookup> {
    const undisclosed = { status: "undisclosed" } as const;
    const user =
      (await this.dependencies.users.findById({ id: input.actor })) ??
      (input.actor.includes("@")
        ? await this.dependencies.users.findByEmail({ email: input.actor })
        : null);
    if (!user) return undisclosed;

    const member = await this.isOrganizationMember({
      organizationId: input.organizationId,
      userId: user.id,
    });
    if (!member) return undisclosed;

    const workspace = await this.dependencies.organizations
      .getPersonalWorkspace({
        userId: user.id,
        organizationId: input.organizationId,
      })
      .catch((error: unknown) => {
        if (TeamNotFoundError.is(error)) return null;
        throw error;
      });
    if (!workspace) return undisclosed;

    return {
      status: "found",
      workspace: {
        userId: user.id,
        // The admin reading the link needs a person, and any of the three
        // columns identifies one; the id is the last resort rather than a blank.
        displayName: user.name ?? user.email ?? user.id,
        teamId: workspace.team.id,
        projectId: workspace.project.id,
        projectSlug: workspace.project.slug,
      },
    };
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private organizationOf(projectId: string): Promise<string> {
    return this.dependencies.projects.getOrganizationId(projectId);
  }
}

/**
 * Who a project-scoped write is recorded against.
 *
 * A legacy project API key is bound to a project rather than to a person, so
 * there is no user to name; `svc_<projectId>` is what the audit row carries
 * instead, and it has to be one string, decided once.
 */
/** An operator acting as a member holds no grant to issue a key as them (F05). */
function refuseImpersonatedKeyMint(input: { impersonatorId: string | undefined }): void {
  if (!input.impersonatorId) return;
  throw new ImpersonationCannotMintCredentialError();
}

function attributedUserId(by: GovernanceProjectCaller): string {
  return by.userId ?? `svc_${by.projectId}`;
}
