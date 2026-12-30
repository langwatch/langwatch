import type { BrowserSessionInventoryEntry } from "@langwatch/auth-contract";
import type { EntitlementOperator } from "@langwatch/entitlement-contract";
import { moduleApi } from "@langwatch/module";

import type {
  RecordWorkspaceViewInput,
  RecordWorkspaceViewResult,
  GovernanceCallSurface,
} from "./admin-workspace-view-audit.ts";
import type {
  AiToolEntry,
  AiToolMemberInput,
  AiToolOrganizationInput,
  AiToolProviderOption,
  AiToolStarterTileChoice,
  CreateAiToolEntryInput,
  FindAiToolEntryInput,
  ReorderAiToolEntriesInput,
  SeedAiToolStarterPackInput,
  UpdateAiToolEntryInput,
} from "./ai-tool-catalog.ts";
import type {
  AnomalyRule,
  CreateAnomalyRuleInput,
  UpdateAnomalyRuleInput,
} from "./anomaly-rule.ts";
import type { Department, DepartmentAssignments } from "./department.ts";
import type { CliBootstrapResult } from "./features/cli/cli-bootstrap.ts";
import type {
  CliSessionCard,
  CliSessionRevocation,
  CliUserInput,
  RevokeCliSessionInput,
} from "./features/cli/cli-sessions.ts";
import type {
  GovernanceCliBudgetStatusAnswer,
  GovernanceCliBootstrapAnswer,
  GovernanceCliBudgetOverviewAnswer,
  GovernanceCliPersonalProjectAnswer,
  GovernanceCliVirtualKeyAnswer,
  GovernanceCliIngestionSourcesAnswer,
  GovernanceCliIngestionSourceEventsAnswer,
  GovernanceCliIngestionSourceHealthAnswer,
  GovernanceCliGovernanceStatusAnswer,
  GovernanceCliIngestionTemplatesAnswer,
  GovernanceCliIngestionKeyAnswer,
  GovernanceCliIngestionKeysAnswer,
  GovernanceCliIngestionKeyStateAnswer,
  GovernanceCliKeyLookupRequest,
  GovernanceCliRawRequest,
  GovernanceCliRequest,
  GovernanceCliSourceEventsRequest,
  GovernanceCliSourceRequest,
  GovernanceCliSourcesRequest,
} from "./features/cli/governance-cli-rest.schemas.ts";
import type {
  GovernanceCostDayRecords,
  GovernanceCostModelBreakdown,
  GovernanceCostPeriodRecordsInput,
  GovernanceCostProviderDayBreakdown,
  GovernanceCostSummary,
  GovernanceCostWindowInput,
  GovernanceSpenderBreakdown,
} from "./features/cost/governance-cost.ts";
import type {
  GovernanceIngestOtlpInput,
  GovernanceIngestResponse,
  GovernanceIngestWebhookInput,
} from "./features/ingestion/governance-ingest-rest.schemas.ts";
import type {
  PersonalIngestionKeyListing,
  PersonalIngestionKeyMint,
  RotatedIngestionKey,
} from "./features/ingestion/ingestion-key.trpc.ts";
import type {
  ActivityEventDetailRow,
  ActivityMonitorPagedWindowQuery,
  ActivityMonitorSummary,
  ActivityMonitorWindowQuery,
  IngestionSourceHealthRow,
  RecentAnomalyRow,
  SourceHealthMetrics,
  SpendByDepartmentRow,
  SpendByTeamRow,
  SpendByUserRow,
  SpendOverTimeGroupBy,
  SpendOverTimeResult,
} from "./features/ingestion/ingestion-source-activity.queries.ts";
import type { IssuedIngestionKey } from "./features/ingestion/ingestion-source-key.commands.ts";
import type {
  IngestionSourceDto,
  OttlStarterTemplate,
} from "./features/ingestion/ingestion-source.ts";
import type {
  IngestionSourceCreateInput,
  IngestionSourceUpdateInput,
  TestAgentListingInput,
  TestAgentListingResult,
} from "./features/ingestion/ingestion-sources.trpc.ts";
import type {
  ArchiveIngestionTemplateInput,
  CloneIngestionTemplateInput,
  CreateIngestionTemplateInput,
  IngestionTemplate,
  UpdateIngestionTemplateOttlInput,
} from "./features/ingestion/ingestion-template.ts";
import type { OttlValidationResult } from "./features/ingestion/ottl.ts";
import type {
  QuarantineFillInput,
  QuarantineFillStats,
} from "./features/ingestion/quarantine-fill.ts";
import type {
  AgentKillSwitchSummary,
  AgentStopCaller,
  AgentStopPage,
  AgentStopPlan,
  AgentStopSeverity,
  AgentStopStatus,
  AgentStopTarget,
  AgentStopView,
  AwsConnectionInput,
  AwsConnectionView,
} from "./features/kill-switch/agent-kill-switch.ts";
import type {
  OcsfEventsPage,
  OcsfIngestRequest,
  OcsfIngestResponse,
} from "./features/ocsf/ocsf-siem.ts";
import type {
  SecurityLakeConnectionTest,
  SecurityLakeConnectionTestInput,
  SecurityLakeSource,
  SecurityLakeSourceCreateInput,
  SecurityLakeCallers,
  SecurityLakeSourceHealth,
  SecurityLakeSourceUpdateInput,
} from "./features/ocsf/security-lake.ts";
import type { PersonaResolution } from "./features/personal/persona-home.ts";
import type { GovernanceBudgetOverviewForUser } from "./features/personal/personal-budget-overview.ts";
import type {
  MePersonalCredential,
  MeUsage,
  PersonalUsageQueryInput,
  PersonalUsageRollup,
  PersonalUsageWindow,
} from "./features/personal/personal-usage.ts";
import type {
  ArdManifest,
  ArdSearchRequest,
  ArdSearchResponse,
} from "./features/registry/agent-registry-ard.ts";
import type { AgentRegistrySettings } from "./features/registry/agent-registry-settings.ts";
import type {
  AgentRegistryEntry,
  AgentRegistryEventPage,
  AgentRegistryPage,
  AgentRegistryPosture,
  AgentRegistryStatus,
} from "./features/registry/agent-registry.ts";
import type {
  AgentListingRequestResult,
  AgentSyncSourceListing,
  GovernanceAgentRow,
} from "./governance-agents.ts";
import type {
  IdentityMatchConfirmed,
  IdentityMatchRun,
  PeopleScreenPerson,
  PeopleScreenSuggestion,
} from "./governance-people.ts";
import type { GovernanceActorWorkspaceLookup } from "./governance.responses.ts";
import type { GovernanceSetupState } from "./governance.ts";
import type { GovernanceOcsfExportInput, GovernanceOcsfExportPage } from "./ocsf-export.ts";
import type { OrganizationSessionPolicyShape, SessionCeilingApplied } from "./session-policy.ts";

/**
 * Who a project-scoped call is attributed to. `userId` is absent for a legacy
 * project API key, which is bound to a project rather than to a person.
 */
export interface GovernanceProjectCaller {
  readonly projectId: string;
  readonly userId?: string | null;
  /** Which surface initiated the change, for the audit row. */
  readonly surface: GovernanceCallSurface;
}

/**
 * Who reads an answer over the whole organisation, so what is inside a personal project is shown
 * to its owner alone (ADR-272); null for nobody in particular.
 */
export type GovernanceReader =
  | Readonly<{
      type: "user";
      id: string;
      /** The operator acting as this person, whom the record names; null when nobody is. */
      impersonatorId?: string | null;
    }>
  | Readonly<{ type: "apiKey"; id: string }>
  | null;

/** What a template a member may pick is created from. */
export type GovernanceTemplateDraft = Pick<
  CreateIngestionTemplateInput,
  "sourceType" | "displayName" | "description" | "iconAsset" | "credentialSchema" | "ottlRules"
>;

/** Who a call is attributed to, and (for a lazy backfill) what to name them. */
export interface GovernanceCaller {
  readonly id: string;
  readonly displayName?: string | null;
  readonly displayEmail?: string | null;
}

/** A hosted MCP session's server, as the governance tools register on it. */
export type GovernanceMcpToolServer = {
  tool(name: string, description: string, inputSchema: unknown, callback: unknown): unknown;
};

/** One hosted MCP session the governance tools install on. */
export type GovernanceMcpSessionTools = {
  server: GovernanceMcpToolServer;
  /** The project the session's credential is capped at; its organization scopes the tools. */
  projectId: string;
  /** Captured at /api/mcp/authorize; absent for project-apiKey-only sessions. */
  callerUserId: string | undefined;
  /** The session's API key, when opened with one: each tool asks what it holds in the project. */
  callerApiKey?: string | undefined;
};

/** The ingestion-template operations the governance REST family calls. */
export interface GovernanceRestApi {
  /** Installs the governance MCP tools on one hosted MCP session (Alex, 2026-09-27). */
  registerMcpTools(input: GovernanceMcpSessionTools): Promise<void>;
  cliBudgetStatus(input: GovernanceCliRequest): Promise<GovernanceCliBudgetStatusAnswer>;
  cliBootstrapRead(input: GovernanceCliRequest): Promise<GovernanceCliBootstrapAnswer>;
  cliBudgetOverview(input: GovernanceCliRequest): Promise<GovernanceCliBudgetOverviewAnswer>;
  cliPersonalProject(input: GovernanceCliRequest): Promise<GovernanceCliPersonalProjectAnswer>;
  cliVirtualKey(input: GovernanceCliRawRequest): Promise<GovernanceCliVirtualKeyAnswer>;
  cliIngestionSources(
    input: GovernanceCliSourcesRequest,
  ): Promise<GovernanceCliIngestionSourcesAnswer>;
  cliIngestionSourceEvents(
    input: GovernanceCliSourceEventsRequest,
  ): Promise<GovernanceCliIngestionSourceEventsAnswer>;
  cliIngestionSourceHealth(
    input: GovernanceCliSourceRequest,
  ): Promise<GovernanceCliIngestionSourceHealthAnswer>;
  cliGovernanceStatus(input: GovernanceCliRequest): Promise<GovernanceCliGovernanceStatusAnswer>;
  cliIngestionTemplates(
    input: GovernanceCliRequest,
  ): Promise<GovernanceCliIngestionTemplatesAnswer>;
  cliIngestionKey(input: GovernanceCliRawRequest): Promise<GovernanceCliIngestionKeyAnswer>;
  cliIngestionKeys(input: GovernanceCliRequest): Promise<GovernanceCliIngestionKeysAnswer>;
  cliIngestionKeyState(
    input: GovernanceCliKeyLookupRequest,
  ): Promise<GovernanceCliIngestionKeyStateAnswer>;

  ingestOtlpTraces(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse>;
  ingestWebhook(input: GovernanceIngestWebhookInput): Promise<GovernanceIngestResponse>;
  ingestOtlpLogs(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse>;
  ingestOtlpMetrics(input: GovernanceIngestOtlpInput): Promise<GovernanceIngestResponse>;
  isSourceBilled(input: { organizationId: string; sourceType: string }): Promise<boolean>;

  listIngestionTemplatesForMember(scope: { projectId: string }): Promise<IngestionTemplate[]>;
  listIngestionTemplatesForAdmin(scope: { projectId: string }): Promise<IngestionTemplate[]>;
  getIngestionTemplate(input: { projectId: string; id: string }): Promise<IngestionTemplate>;
  createIngestionTemplate(
    input: GovernanceTemplateDraft,
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate>;
  updateIngestionTemplateOttlRules(
    input: { id: string; ottlRules: string },
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate>;
  archiveIngestionTemplate(input: { id: string }, by: GovernanceProjectCaller): Promise<void>;
  cloneIngestionTemplate(
    input: { sourceTemplateId: string },
    by: GovernanceProjectCaller,
  ): Promise<IngestionTemplate>;

  anomalyRuleList(
    input: { organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule[]>;
  anomalyRuleGetById(
    input: { id: string; organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule>;
  anomalyRuleCreate(input: CreateAnomalyRuleInput, by: EntitlementOperator): Promise<AnomalyRule>;
  anomalyRuleUpdate(input: UpdateAnomalyRuleInput, by: EntitlementOperator): Promise<AnomalyRule>;
  anomalyRuleArchive(
    input: { id: string; organizationId: string },
    by: EntitlementOperator,
  ): Promise<AnomalyRule>;

  activitySummary(
    input: ActivityMonitorWindowQuery,
    by: EntitlementOperator,
  ): Promise<ActivityMonitorSummary>;
  activitySpendByUser(
    input: ActivityMonitorPagedWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByUserRow[]>;
  activitySpendByTeam(
    input: ActivityMonitorPagedWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByTeamRow[]>;
  activitySpendByDepartment(
    input: ActivityMonitorWindowQuery,
    by: EntitlementOperator,
  ): Promise<SpendByDepartmentRow[]>;
  activitySpendOverTime(
    input: ActivityMonitorWindowQuery & { groupBy: SpendOverTimeGroupBy },
    by: EntitlementOperator,
  ): Promise<SpendOverTimeResult>;
  activityRecentAnomalies(
    input: { organizationId: string; limit: number },
    by: EntitlementOperator,
  ): Promise<RecentAnomalyRow[]>;
  activityIngestionSourcesHealth(
    input: { organizationId: string },
    by: EntitlementOperator,
  ): Promise<IngestionSourceHealthRow[]>;
  activityEventsForSource(
    input: { organizationId: string; sourceId: string; limit: number; beforeIso?: string },
    by: EntitlementOperator,
  ): Promise<ActivityEventDetailRow[]>;
  activitySourceHealthMetrics(
    input: { organizationId: string; sourceId: string },
    by: EntitlementOperator,
  ): Promise<SourceHealthMetrics>;
  aiToolListForUser(input: AiToolMemberInput): Promise<AiToolEntry[]>;
  aiToolProviderAvailability(input: AiToolMemberInput): Promise<{ configuredProviders: string[] }>;
  aiToolClaudeCodeOtlpEndpoint(
    input: AiToolOrganizationInput,
  ): Promise<{ endpoint: string | null }>;
  aiToolListForAdmin(input: AiToolOrganizationInput): Promise<AiToolEntry[]>;
  aiToolGetById(input: FindAiToolEntryInput): Promise<AiToolEntry>;
  aiToolCreate(input: CreateAiToolEntryInput): Promise<AiToolEntry>;
  aiToolUpdate(input: UpdateAiToolEntryInput): Promise<AiToolEntry>;
  aiToolRemove(input: FindAiToolEntryInput): Promise<AiToolEntry>;
  aiToolSeedStarterPack(
    input: SeedAiToolStarterPackInput,
  ): Promise<{ created: number; updated: number; skipped: number }>;
  /** Main's `ensureDefaultCatalog`: the starter set, only for an organization with no entries. */
  aiToolEnsureDefaultCatalog(
    input: AiToolOrganizationInput,
  ): Promise<{ hasSeeded: boolean; created: number }>;
  aiToolStarterPackCatalog(): AiToolStarterTileChoice[];
  aiToolListProviderOptionsForAdmin(
    input: AiToolOrganizationInput,
  ): Promise<AiToolProviderOption[]>;
  aiToolListRoutingPolicyOptionsForAdmin(
    input: AiToolOrganizationInput,
  ): Promise<{ id: string; name: string }[]>;
  aiToolReorder(input: ReorderAiToolEntriesInput): Promise<void>;
  templateListForUser(input: { organizationId: string }): Promise<IngestionTemplate[]>;
  templateListForOrgAdmin(input: { organizationId: string }): Promise<IngestionTemplate[]>;
  /** The member shape, at `aiTools:view`: `ottlRules` is empty, as in `templateListForUser`. */
  templateGetByIdForMember(input: {
    id: string;
    organizationId: string;
  }): Promise<IngestionTemplate>;
  templateCreateOrg(input: CreateIngestionTemplateInput): Promise<IngestionTemplate>;
  templateUpdateOttlRules(input: UpdateIngestionTemplateOttlInput): Promise<IngestionTemplate>;
  templateArchiveOrg(input: ArchiveIngestionTemplateInput): Promise<void>;
  templateCloneFromPlatform(input: CloneIngestionTemplateInput): Promise<IngestionTemplate>;
  ingestionKeyList(input: {
    organizationId: string;
    userId: string;
  }): Promise<PersonalIngestionKeyListing[]>;
  /** No key is minted while an impersonator acts as the member. */
  ingestionKeyInstall(
    input: PersonalIngestionKeyMint & { impersonatorId?: string | undefined },
  ): Promise<IssuedIngestionKey>;
  ingestionKeyRotate(
    input: PersonalIngestionKeyMint & { impersonatorId?: string | undefined },
  ): Promise<RotatedIngestionKey>;
  ingestionKeyRevoke(input: {
    organizationId: string;
    userId: string;
    apiKeyId: string;
    surface?: GovernanceCallSurface;
  }): Promise<void>;
  sessionPolicyGet(input: { organizationId: string }): Promise<OrganizationSessionPolicyShape>;
  sessionPolicySetMaxDuration(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<SessionCeilingApplied>;
  governanceAgentsSyncSources(input: { organizationId: string }): Promise<AgentSyncSourceListing[]>;
  governanceAgentsRequestListing(input: {
    organizationId: string;
  }): Promise<AgentListingRequestResult>;
  governanceAgentsList(input: {
    organizationId: string;
    reader: GovernanceReader;
  }): Promise<GovernanceAgentRow[]>;
  governanceCostSummary(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostSummary>;
  governanceCostDailyByProvider(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostProviderDayBreakdown>;
  governanceCostSpendByModel(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostModelBreakdown>;
  governanceCostPeriodRecords(
    input: GovernanceCostPeriodRecordsInput,
    by: EntitlementOperator,
  ): Promise<GovernanceCostDayRecords>;
  governanceCostSpenders(
    input: GovernanceCostWindowInput,
    by: EntitlementOperator,
  ): Promise<GovernanceSpenderBreakdown>;
  governancePeopleList(input: { organizationId: string }): Promise<PeopleScreenPerson[]>;
  governancePeopleSuggestions(input: { organizationId: string }): Promise<PeopleScreenSuggestion[]>;
  governancePeopleRunMatch(input: { organizationId: string }): Promise<IdentityMatchRun>;
  governancePeopleConfirmSuggestion(input: {
    organizationId: string;
    suggestionId: string;
  }): Promise<IdentityMatchConfirmed>;
  cliSessionListForUser(input: CliUserInput): Promise<CliSessionCard[]>;
  cliSessionRevoke(input: RevokeCliSessionInput): Promise<CliSessionRevocation>;
  cliSessionRevokeAll(input: CliUserInput): Promise<CliSessionRevocation>;
  personalWebSessionList(input: {
    userId: string;
    currentSessionId?: string | undefined;
  }): Promise<BrowserSessionInventoryEntry[]>;
  personalWebSessionEnd(input: {
    userId: string;
    sessionId: string;
    currentSessionId?: string | undefined;
  }): Promise<{ ended: number }>;
  personalWebSessionsEndForIdentifier(input: {
    userId: string;
    identifierId: string;
  }): Promise<{ ended: number }>;
  ingestionSourceList(input: { organizationId: string }): Promise<IngestionSourceDto[]>;
  ingestionSourceGet(input: { id: string; organizationId: string }): Promise<IngestionSourceDto>;
  ingestionSourceCreate(
    input: IngestionSourceCreateInput & { actorUserId: string },
  ): Promise<{ source: IngestionSourceDto; ingestSecret: string | null }>;
  ingestionSourceUpdate(input: IngestionSourceUpdateInput): Promise<IngestionSourceDto>;
  ingestionSourceRotateSecret(input: {
    id: string;
    organizationId: string;
    /** A session's impersonator: no secret is minted while one acts as a member. */
    impersonatorId?: string | undefined;
  }): Promise<{ source: IngestionSourceDto; ingestSecret: string }>;
  ingestionSourceArchive(input: {
    id: string;
    organizationId: string;
  }): Promise<IngestionSourceDto>;
  ingestionSourceValidateOttl(input: { statements: string[] }): Promise<OttlValidationResult>;
  ingestionSourceOttlStarter(input: { sourceType: string }): OttlStarterTemplate;
  /** Lists the provider's agents for an unsaved configuration, recording nothing. */
  ingestionSourceTestAgentListing(input: TestAgentListingInput): Promise<TestAgentListingResult>;
  /** Lists a saved source's agents, recording nothing; another organisation's source is a 404. */
  ingestionSourceTestAgentListingForSource(input: {
    organizationId: string;
    sourceId: string;
  }): Promise<TestAgentListingResult>;
  governanceSetupState(input: { organizationId: string }): Promise<GovernanceSetupState>;
  governanceResolveHome(
    input: { organizationId: string },
    by: { id: string },
  ): Promise<PersonaResolution>;
  governanceOcsfExport(
    input: GovernanceOcsfExportInput,
    by: EntitlementOperator,
  ): Promise<GovernanceOcsfExportPage>;
  governanceQuarantineFillStats(input: QuarantineFillInput): Promise<QuarantineFillStats>;
  governanceRecordWorkspaceView(
    input: RecordWorkspaceViewInput,
  ): Promise<RecordWorkspaceViewResult>;
  getActorWorkspace(input: {
    organizationId: string;
    actor: string;
  }): Promise<GovernanceActorWorkspaceLookup>;
  departmentList(input: { organizationId: string }): Promise<Department[]>;
  departmentAssignments(input: {
    organizationId: string;
    callerUserId: string | null;
  }): Promise<DepartmentAssignments>;
  departmentCreate(input: { organizationId: string; name: string }): Promise<Department>;
  departmentRename(input: {
    id: string;
    organizationId: string;
    name: string;
  }): Promise<Department>;
  departmentArchive(input: { id: string; organizationId: string }): Promise<void>;
  departmentResolveByNameOrCreate(input: {
    organizationId: string;
    name: string;
  }): Promise<Department>;
  departmentAssignUser(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<void>;
  departmentAssignTeam(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<void>;
  departmentAssignProject(input: {
    organizationId: string;
    projectId: string;
    departmentId: string | null;
  }): Promise<void>;
  /** One person's own usage against a tenant the caller resolved. */
  personalUsage(input: PersonalUsageQueryInput): Promise<PersonalUsageRollup>;
  /** `/api/me/usage`: the key's own usage; its credential's class is half the decision. */
  getPersonalUsage(input: {
    projectId: string;
    credential: MePersonalCredential;
    window?: { startMs: number; endMs: number };
  }): Promise<MeUsage>;
  /** The caller's own /me rollup; `user_not_in_organization` (403) outside the organization. */
  personalUsageDashboard(
    input: { organizationId: string; window?: PersonalUsageWindow },
    by: GovernanceCaller,
  ): Promise<PersonalUsageRollup>;
  personalBudgetOverview(
    input: { organizationId: string; includeTopModels?: boolean },
    by: GovernanceCaller,
  ): Promise<GovernanceBudgetOverviewForUser>;
  cliBootstrap(
    input: { organizationId: string },
    by: GovernanceCaller,
  ): Promise<CliBootstrapResult>;
  /** The organisation's agent registry, a page at a time (specs/agent-registry.feature). */
  listRegistryAgents(input: {
    organizationId: string;
    reader: GovernanceReader;
    limit: number;
    cursor?: string;
    updatedSince?: string;
    status?: AgentRegistryStatus;
    posture?: AgentRegistryPosture;
  }): Promise<AgentRegistryPage>;
  /** Throws `agent_registry_entry_not_found` for an id outside the organisation. */
  getRegistryAgent(input: {
    organizationId: string;
    reader: GovernanceReader;
    id: string;
  }): Promise<AgentRegistryEntry>;
  /** One agent's changes after a sequence, oldest first; each carries the entry at its version. */
  listRegistryAgentVersions(input: {
    organizationId: string;
    reader: GovernanceReader;
    id: string;
    cursor?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage>;
  /** The organisation's change feed after a sequence, in order. */
  listRegistryEvents(input: {
    organizationId: string;
    reader: GovernanceReader;
    after?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage>;
  getRegistryArdManifest(input: {
    organizationId: string;
    reader: GovernanceReader;
  }): Promise<ArdManifest>;
  searchRegistryArd(input: {
    organizationId: string;
    reader: GovernanceReader;
    request: ArdSearchRequest;
  }): Promise<ArdSearchResponse>;
  /** The organisation's dormancy window; 30 days until it saves one. */
  getRegistrySettings(input: { organizationId: string }): Promise<AgentRegistrySettings>;
  saveRegistrySettings(input: {
    organizationId: string;
    dormantAfterDays: number;
  }): Promise<AgentRegistrySettings>;

  // The agent kill switch (specs/agent-kill-switch.feature).
  findAgentKillSwitchSummaries(input: {
    organizationId: string;
  }): Promise<AgentKillSwitchSummary[]>;
  findPendingAgentStops(input: { organizationId: string }): Promise<AgentStopView[]>;
  /** Throws `agent_registry_entry_not_found` for an agent outside the organisation. */
  getAgentStopPlan(input: { organizationId: string; agentId: string }): Promise<AgentStopPlan>;
  /**
   * Throws `agent_stop_target_invalid` for a target the organisation does not hold, and
   * `agent_stop_plan_conflict` when `expectedVersion` is given and the plan was saved since.
   * Writes one audit row naming the agent and `caller`, refused saves included.
   */
  setAgentStopPlan(input: {
    organizationId: string;
    agentId: string;
    targets: readonly AgentStopTarget[];
    expectedVersion?: number;
    caller: AgentStopCaller;
  }): Promise<AgentStopPlan>;
  findAwsConnections(input: { organizationId: string }): Promise<AwsConnectionView[]>;
  /** Writes an audit row naming `userId`, the person who added it. */
  createAwsConnection(input: {
    organizationId: string;
    connection: AwsConnectionInput;
    userId: string | null;
    /** The operator behind an impersonated person, recorded beside `userId`. */
    impersonatorId?: string;
  }): Promise<AwsConnectionView>;
  /**
   * Throws `governance_aws_connection_in_use` while a plan target or unrestored stop uses it; a
   * delete that removed a connection writes an audit row naming `userId`.
   */
  deleteAwsConnection(input: {
    organizationId: string;
    connectionId: string;
    userId: string | null;
    /** The operator behind an impersonated person, recorded beside `userId`. */
    impersonatorId?: string;
  }): Promise<{ deleted: boolean }>;
  requestAgentStop(input: {
    organizationId: string;
    agentId: string;
    reason: string;
    severity: AgentStopSeverity;
    /** Throws `agent_stop_plan_changed` when given and the plan no longer holds exactly these. */
    expectedTargetIds?: readonly string[];
    caller: AgentStopCaller;
  }): Promise<AgentStopView>;
  approveAgentStop(input: {
    organizationId: string;
    stopId: string;
    note?: string;
    /** Throws `agent_stop_plan_changed` when given and the stop no longer holds exactly these. */
    expectedTargetIds?: readonly string[];
    caller: AgentStopCaller;
  }): Promise<AgentStopView>;
  denyAgentStop(input: {
    organizationId: string;
    stopId: string;
    note?: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView>;
  restoreAgentStop(input: {
    organizationId: string;
    stopId: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView>;
  /**
   * Applies again every target the stop has not stopped, plus plan targets added since; throws
   * `agent_stop_not_retryable` unless the stop is quarantined, stop_failed or restore_failed.
   */
  retryAgentStop(input: {
    organizationId: string;
    stopId: string;
    caller: AgentStopCaller;
  }): Promise<AgentStopView>;
  /** The agent's latest stop; throws `agent_stop_not_found` when it was never stopped. */
  getLatestAgentStop(input: { organizationId: string; agentId: string }): Promise<AgentStopView>;
  /** Latest request first, `limit` at a time; a cursor it never returned is a validation error. */
  listAgentStops(input: {
    organizationId: string;
    statuses?: readonly AgentStopStatus[];
    limit: number;
    cursor?: string;
  }): Promise<AgentStopPage>;
  /** The organisation's governance events as OCSF 1.9.0, after the cursor. */
  listOcsfEvents(
    input: OcsfExportWindow & { sourceType?: string; sourceId?: string },
  ): Promise<OcsfEventsPage>;
  /** The organisation's project traces as OCSF 1.9.0, one event per trace. Personal projects closed
   *  to the reader are left out, and naming one is refused as an unknown project is. */
  listOcsfProjectTraces(
    input: OcsfExportWindow & { reader: GovernanceReader; projectId?: string },
  ): Promise<OcsfEventsPage>;
  /** The organisation's audit log as OCSF 1.9.0, oldest first. A failure in a personal project
   *  closed to the reader says that it failed, without the error's text. */
  listOcsfAudit(input: OcsfExportWindow & { reader: GovernanceReader }): Promise<OcsfEventsPage>;
  /** Stores OCSF events another source sent; one row per (source, metadata.uid). */
  ingestOcsfEvents(
    input: OcsfIngestRequest & { organizationId: string },
  ): Promise<OcsfIngestResponse>;
  securityLakeSourceCreate(
    input: SecurityLakeSourceCreateInput & { organizationId: string; actorUserId: string | null },
  ): Promise<SecurityLakeSource>;
  securityLakeSourceUpdate(
    input: SecurityLakeSourceUpdateInput & { id: string; organizationId: string },
  ): Promise<SecurityLakeSource>;
  /** The source with the external id LangWatch generated, for the trust policy. */
  securityLakeSourceGet(input: { id: string; organizationId: string }): Promise<SecurityLakeSource>;
  securityLakeSourceTest(
    input: SecurityLakeConnectionTestInput & { id: string; organizationId: string },
  ): Promise<SecurityLakeConnectionTest>;
  securityLakeSourceHealth(input: {
    id: string;
    organizationId: string;
  }): Promise<SecurityLakeSourceHealth>;
  securityLakeCallersWithoutTraces(input: { organizationId: string }): Promise<SecurityLakeCallers>;
}

/** The window and cursor every OCSF export stream takes. */
export type OcsfExportWindow = {
  organizationId: string;
  limit: number;
  since?: string;
  until?: string;
  cursor?: string;
};

export const GovernanceRestApi = moduleApi<GovernanceRestApi>()("governance");
