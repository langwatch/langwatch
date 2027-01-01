import { AuditLogApi } from "@langwatch/audit-log-contract";
import { type AuthzPermission, type PrincipalRef } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  DataPrivacyApi,
  type DataPrivacyPiiRedactionLevel,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import {
  OrganizationApi,
  type OrganizationRestMemberSummary,
  type OrganizationRestMemberTeamBinding,
} from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import {
  type FindIdentityOptions,
  ProjectApi,
  type ProjectApi as ProjectApiContract,
  revokeLegacyApiKeysForSuspensionInputSchema,
  type LegacyApiKeysRetired,
  type RevokeLegacyApiKeysForSuspensionInput,
  type ActiveProjectsByScopes,
  type ActiveProjectsByScopesInput,
  type InternalProject,
  type InternalProjectKind,
  type InternalProjectQuery,
  type OrgAdminResolution,
  type ArchivedProject,
  type Project,
  type ProjectIdentity,
  type ProjectLegacyKey,
  type ProjectLegacyKeyStatus,
  type ProjectPersonalPrivacy,
  type ProjectWithTeam,
  type PaginatedProjects,
  type TraceDestinationDecision,
  type TraceDestinationInput,
  type TraceDestinationProject,
  type TraceSharingConfig,
  type SetTraceSharingInput,
  type UpdateProjectInput,
  type UpdateProjectMetadataInput,
  type ProjectUsageCount,
  type ProjectPath,
  type SearchProjectsResult,
  type AggregateMemberCandidate,
  type AggregateRule,
  type AggregateRuleMembers,
  type LiveAggregate,
  type StoredAggregateProject,
  type ProjectKind,
} from "@langwatch/project-contract";
import type * as projectContractModule from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";

import type { ProjectRepositories } from "../repositories/project.repositories.ts";
import type { ProjectRepository } from "../repositories/project.repository.ts";
import { AggregateProjectService } from "../services/aggregate-project.service.ts";
import { PersonalProjectPrivacyService } from "../services/personal-project-privacy.service.ts";
import { PersonalProjectService } from "../services/personal-project.service.ts";
import {
  ProjectCreatedNoticeService,
  type ProjectLifecycleSenders,
} from "../services/project-created-notice.service.ts";
import { ProjectCredentialsService } from "../services/project-credentials.service.ts";
import {
  ProjectFactsBackfillService,
  type ProjectFactsBackfillReport,
  type ProjectFactsBackfillRun,
} from "../services/project-facts-backfill.service.ts";
import {
  ProjectHistoryListingService,
  type ProjectHistoryListingReport,
  type ProjectHistoryListingRun,
  type ProjectHistoryListingSenders,
} from "../services/project-history-listing.service.ts";
import {
  ProjectLegacyKeyHashService,
  type LegacyKeyHashReport,
  type LegacyKeyHashRun,
} from "../services/project-legacy-key-hash.service.ts";
import {
  ProjectLegacyKeyNoticeService,
  type LegacyKeyNotice,
} from "../services/project-legacy-key-notice.service.ts";
import { ProjectOperationsService } from "../services/project-operations.service.ts";
import { ProjectRequestService } from "../services/project-request.service.ts";
import {
  ProjectReservedSlugService,
  type ReservedSlugReport,
} from "../services/project-reserved-slug.service.ts";
import { ProjectScheduledWorkService } from "../services/project-scheduled-work.service.ts";
import { ProjectService as ProjectApplicationService } from "../services/project.service.ts";
import type { ProjectManagementApi } from "../transport/project.rest.ts";
import type { ProjectBrowserApi, ProjectPermissionScope } from "../transport/project.trpc.ts";

type ProjectDependencies = Readonly<{
  organizations: typeof OrganizationApi;
  /**
   * Asked about a scope the door's declared check did not resolve. Every
   * process that installs this module installs AuthZ, which is what makes it
   * a dependency rather than an answer the door has to carry in.
   */
  authorization: typeof AuthzApi;
  auditLog: typeof AuditLogApi;
  /** Owns the project's PII level, which `/api/projects` reads and writes by name. */
  dataPrivacy: typeof DataPrivacyApi;
}>;
/** The one logger member this module reads; a test hands its own through `create`. */
type ProjectLogger = Readonly<{
  error: (payload: Readonly<Record<string, unknown>>, message: string) => void;
}>;
type ProjectSetup = FeatureSetup<ProjectDependencies, undefined, ProjectRepositories>;

/**
 * The project application: what peer modules, `/api/projects` and the browser
 * door each call, handed through the operations-only proxy — an unserved
 * member throws at first request, which `implements` turns into a build failure.
 */
export class ProjectModule implements ProjectApiContract, ProjectManagementApi, ProjectBrowserApi {
  listPaths(input: { projectIds: string[] }): Promise<ProjectPath[]> {
    return this.#projectService.listPaths(input);
  }

  findProjectsWithDepartments(input: {
    organizationId: string;
    hiddenKinds: readonly string[];
  }): Promise<{ id: string; name: string; departmentId: string | null }[]> {
    return this.#projectService.findProjectsWithDepartments(input);
  }

  assignProjectDepartment(input: {
    organizationId: string;
    projectId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    return this.#projectService.assignProjectDepartment(input);
  }

  static readonly contract = ProjectApi;
  static readonly dependencies: ProjectDependencies = {
    organizations: OrganizationApi,
    authorization: AuthzApi,
    auditLog: AuditLogApi,
    dataPrivacy: DataPrivacyApi,
  };

  readonly #projectService: ProjectApplicationService;
  readonly #operations: ProjectOperationsService;
  readonly #lifecycle: ProjectCreatedNoticeService;
  readonly #factsBackfill: ProjectFactsBackfillService;
  readonly #historyListing: ProjectHistoryListingService;
  readonly #reservedSlugs: ProjectReservedSlugService;
  readonly #legacyKeyHashes: ProjectLegacyKeyHashService;
  readonly #scheduledWork: ProjectScheduledWorkService;
  readonly #authorization: AuthzApi;
  readonly #dataPrivacy: DataPrivacyApi;
  readonly #organizations: Pick<OrganizationApi, "isMember" | "getMember">;
  readonly #personalProjects: PersonalProjectService;
  readonly #personalPrivacy: PersonalProjectPrivacyService;
  readonly #legacyKeyNotices: ProjectLegacyKeyNoticeService;
  readonly #aggregates: AggregateProjectService;
  /** Governance's aggregate reads (M8487-RULE-OWNER); held as `auth.app.ts` holds its own. */
  readonly #aggregateReads: ProjectRepository;
  readonly #requests = ProjectRequestService.create({
    projects: this,
    findLegacyKeys: (input) => this.#operations.findLegacyKeys(input),
    decideManageable: (input) => this.#decideManageable(input),
    probePermission: (input) => this.probePermission(input),
  });
  private constructor({
    projectService,
    operations,
    lifecycle,
    factsBackfill,
    historyListing,
    reservedSlugs,
    legacyKeyHashes,
    scheduledWork,
    authorization,
    dataPrivacy,
    organizations,
    personalProjects,
    aggregates,
    aggregateReads,
  }: {
    projectService: ProjectApplicationService;
    operations: ProjectOperationsService;
    lifecycle: ProjectCreatedNoticeService;
    factsBackfill: ProjectFactsBackfillService;
    historyListing: ProjectHistoryListingService;
    reservedSlugs: ProjectReservedSlugService;
    legacyKeyHashes: ProjectLegacyKeyHashService;
    scheduledWork: ProjectScheduledWorkService;
    authorization: AuthzApi;
    dataPrivacy: DataPrivacyApi;
    organizations: Pick<OrganizationApi, "isMember" | "getMember">;
    personalProjects: PersonalProjectService;
    aggregates: AggregateProjectService;
    aggregateReads: ProjectRepository;
  }) {
    this.#projectService = projectService;
    this.#operations = operations;
    this.#lifecycle = lifecycle;
    this.#factsBackfill = factsBackfill;
    this.#historyListing = historyListing;
    this.#reservedSlugs = reservedSlugs;
    this.#legacyKeyHashes = legacyKeyHashes;
    this.#scheduledWork = scheduledWork;
    this.#authorization = authorization;
    this.#dataPrivacy = dataPrivacy;
    this.#organizations = organizations;
    this.#personalProjects = personalProjects;
    this.#aggregates = aggregates;
    this.#aggregateReads = aggregateReads;
    this.#personalPrivacy = PersonalProjectPrivacyService.create({
      projects: aggregateReads,
      authorization,
    });
    this.#legacyKeyNotices = ProjectLegacyKeyNoticeService.create({ projects: projectService });
  }

  static create({
    dependencies,
    repositories,
    logger = createLogger("langwatch:project"),
  }: ProjectSetup & { logger?: ProjectLogger }): ProjectModule {
    const lifecycle = ProjectCreatedNoticeService.create({
      logger,
      projects: repositories.projects,
    });
    const credentials = ProjectCredentialsService.create();
    const projects = ProjectApplicationService.create({
      repository: repositories.projects,
      credentials,
      organizations: dependencies.organizations,
      authorization: dependencies.authorization,
      created: lifecycle,
    });
    const operations = ProjectOperationsService.create({
      projects,
      storageSettings: repositories.storageSettings,
      auditLog: dependencies.auditLog,
      lifecycle,
      logger,
    });
    return new ProjectModule({
      projectService: projects,
      operations,
      lifecycle,
      factsBackfill: ProjectFactsBackfillService.create({
        projects: repositories.projects,
        lifecycle,
        logger: createLogger("langwatch:project:facts-backfill"),
      }),
      historyListing: ProjectHistoryListingService.create({
        projects: repositories.projects,
        logger: createLogger("langwatch:project:history-listing"),
      }),
      reservedSlugs: ProjectReservedSlugService.create({ projects: repositories.projects }),
      legacyKeyHashes: ProjectLegacyKeyHashService.create({ projects: repositories.projects }),
      scheduledWork: ProjectScheduledWorkService.create({
        projects: repositories.projects,
        authorization: dependencies.authorization,
      }),
      authorization: dependencies.authorization,
      dataPrivacy: dependencies.dataPrivacy,
      organizations: dependencies.organizations,
      personalProjects: PersonalProjectService.create({
        projects: repositories.projects,
        credentials,
        lifecycle,
      }),
      aggregates: AggregateProjectService.create({
        repository: repositories.projects,
        organizations: dependencies.organizations,
        lifecycle,
      }),
      aggregateReads: repositories.projects,
    });
  }

  /**
   * This module's own application, as the browser door reaches it: the door
   * holds one reference, so the project reads its procedures make and the
   * deployment answers they need arrive through the same object.
   */
  projects(): ProjectApiContract {
    return this;
  }

  /** project_lifecycle's senders, once the pipeline registers in this process. */
  connectLifecycle(senders: ProjectLifecycleSenders): void {
    this.#lifecycle.connect(senders);
  }

  /** The history listing's senders, from the same pipeline. */
  connectHistoryListing(senders: ProjectHistoryListingSenders): void {
    this.#historyListing.connect(senders);
  }

  /** Records a project organization created (a personal one, §9); throws so the queue retries. */
  recordProjectCreated(
    input: Readonly<{ projectId: string; organizationId: string }>,
  ): Promise<void> {
    return this.#lifecycle.record(input);
  }

  /** Project's reactions to organization's personal-workspace facts, for the lifecycle pipeline. */
  personalProjects(): PersonalProjectService {
    return this.#personalProjects;
  }

  /** The `project:record-created-facts` step's body: every project's facts, one pass. */
  recordExistingFacts(input: ProjectFactsBackfillRun): Promise<ProjectFactsBackfillReport> {
    return this.#factsBackfill.recordExisting(input);
  }

  /** The `project:list-personal-owner-and-first-message-facts` step's body, one pass. */
  sendHistoryFacts(input: ProjectHistoryListingRun): Promise<ProjectHistoryListingReport> {
    return this.#historyListing.sendHistory(input);
  }

  /** The `project:reslug-reserved-dashboards` step's body: moves projects off a reserved slug. */
  reslugReservedProjects(input: {
    dryRun: boolean;
    signal: AbortSignal;
  }): Promise<ReservedSlugReport> {
    return this.#reservedSlugs.reslugReserved(input);
  }

  /** The `project:hash-legacy-api-keys` step's body: every project's key digest, one pass. */
  hashLegacyApiKeys(input: LegacyKeyHashRun): Promise<LegacyKeyHashReport> {
    return this.#legacyKeyHashes.hashExisting(input);
  }

  /**
   * Whether `by` holds `permission` at a scope the door's check did not
   * resolve. `by` is an argument because this is the process's one instance —
   * reading a "current user" from anywhere else would answer for whoever asked last.
   */
  probePermission(input: {
    permission: AuthzPermission;
    scope: ProjectPermissionScope;
    by: Readonly<{ id: string }>;
  }): Promise<boolean> {
    const { permission, scope, by } = input;

    switch (scope.tier) {
      case "project":
        return this.#authorization.hasPermission({
          userId: by.id,
          permission,
          projectId: scope.id,
        });
      case "team":
        return this.#authorization.hasPermission({ userId: by.id, permission, teamId: scope.id });
      case "organization":
        return this.#authorization.hasPermission({
          userId: by.id,
          permission,
          organizationId: scope.id,
        });
    }
  }

  archiveOtherProject(input: {
    projectId: string;
    projectToArchiveId: string;
    by: Readonly<{ id: string }>;
  }): Promise<{ alreadyArchived: boolean }> {
    return this.#requests.archiveOtherProject(input);
  }

  legacyKeys(input: {
    organizationId: string;
    by: Readonly<{ id: string }>;
  }): Promise<ProjectLegacyKey[]> {
    return this.#requests.findLegacyKeys(input);
  }

  /** `project:manage` for every project read, in one decision off one grant snapshot. */
  async #decideManageable({
    organizationId,
    projects,
    by,
  }: {
    organizationId: string;
    projects: readonly Readonly<{ projectId: string; teamId: string }>[];
    by: Readonly<{ id: string }>;
  }): Promise<ReadonlyMap<string, boolean>> {
    const decision = await this.#authorization.canBatchByIds({
      principal: { type: "user", id: by.id },
      permission: "project:manage",
      organizationId,
      teams: [],
      projects,
    });

    return decision.projects;
  }

  getLegacyKeyStatus(input: { projectId: string }): Promise<ProjectLegacyKeyStatus> {
    return this.#operations.getLegacyKeyStatus(input);
  }

  /** The notice that this personal project's own old key was refused, for its owner only. */
  legacyKeyNotice(input: {
    projectId: string;
    by: Readonly<{ id: string }>;
  }): Promise<LegacyKeyNotice> {
    return this.#legacyKeyNotices.getNotice(input);
  }

  closeLegacyKeyNotice(input: { projectId: string; by: Readonly<{ id: string }> }): Promise<void> {
    return this.#legacyKeyNotices.closeNotice(input);
  }

  revokeProjectApiKey(input: { projectId: string; by: Readonly<{ id: string }> }): Promise<void> {
    return this.#operations.revokeLegacyProjectKey({ projectId: input.projectId }, input.by);
  }

  /**
   * The management operations, each scoped to the organization the door's
   * credential resolved — never the project itself — so a token issued for one
   * organization cannot reach another's project.
   */
  createInOrganization(
    input: Readonly<{
      organizationId: string;
      userId: string | null;
      teamId?: string | undefined;
      newTeamName?: string | undefined;
      name: string;
      language: string;
      framework: string;
    }>,
  ): Promise<Project> {
    return this.#projectService.create({
      organizationId: input.organizationId,
      userId: input.userId,
      teamId: input.teamId,
      newTeamName: input.newTeamName,
      name: input.name,
      language: input.language,
      framework: input.framework,
    });
  }

  updateInOrganization(
    input: Readonly<{
      projectId: string;
      organizationId: string;
      data: UpdateProjectInput;
      by: PrincipalRef;
    }>,
  ): Promise<Project> {
    return this.#projectService.update({
      id: input.projectId,
      organizationId: input.organizationId,
      data: input.data,
      by: input.by,
    });
  }

  archiveInOrganization(
    input: Readonly<{ projectId: string; organizationId: string }>,
  ): Promise<ArchivedProject> {
    return this.#projectService.archive({
      id: input.projectId,
      organizationId: input.organizationId,
    });
  }

  isMember(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean> {
    return this.#organizations.isMember(input);
  }

  getMember(input: {
    organizationId: string;
    userId: string;
  }): Promise<OrganizationRestMemberSummary & { teams: OrganizationRestMemberTeamBinding[] }> {
    return this.#organizations.getMember(input);
  }

  getPiiRedactionLevel(input: { projectId: string }): Promise<DataPrivacyPiiRedactionLevel> {
    return this.#dataPrivacy.getPiiRedactionLevel(input);
  }

  setPiiRedactionLevel(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    return this.#dataPrivacy.setPiiRedactionLevel(input);
  }

  assertPiiRedactionLevelSettable(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    return this.#dataPrivacy.assertPiiRedactionLevelSettable(input);
  }

  isPresenceEnabled(input: { projectId: string }): Promise<boolean> {
    return this.#projectService.isPresenceEnabled(input);
  }

  findOrganizationId(projectId: string): Promise<string | undefined> {
    return this.#projectService.findOrganizationId(projectId);
  }

  mayRunScheduledWork(input: { projectId: string }): Promise<boolean> {
    return this.#scheduledWork.mayRun(input);
  }

  findOrganizationIds(input: {
    projectIds: readonly string[];
  }): Promise<projectContractModule.ProjectOrganizationRef[]> {
    return this.#projectService.findOrganizationIds(input);
  }

  findSummaryById(projectId: string): Promise<{ name: string; slug: string } | null> {
    return this.#projectService.findSummaryById(projectId);
  }

  searchByQuery(input: {
    query: string;
    organizationId?: string;
    limit?: number;
  }): Promise<SearchProjectsResult[]> {
    return this.#projectService.searchByQuery(input);
  }

  findById(id: string): Promise<Project | null> {
    return this.#projectService.findById(id);
  }

  getOrganizationId(projectId: string): Promise<string> {
    return this.#projectService.getOrganizationId(projectId);
  }

  isTeamMember(input: { projectId: string; userId: string }): Promise<boolean> {
    return this.#projectService.isTeamMember(input);
  }

  getWithTeam(id: string): Promise<ProjectWithTeam> {
    return this.#projectService.getWithTeam(id);
  }

  findWithTeam(id: string): Promise<ProjectWithTeam | null> {
    return this.#projectService.findWithTeam(id);
  }

  listByOrganization(input: {
    organizationId: string;
    page: number;
    limit: number;
    projectIds?: string[];
    includeGovernance?: boolean;
    hiddenKinds?: ProjectKind[];
  }): Promise<PaginatedProjects> {
    return this.#projectService.listByOrganization(input);
  }

  listByTeam(input: {
    organizationId: string;
    teamId: string;
    includeGovernance?: boolean;
  }): Promise<Project[]> {
    return this.#projectService.listByTeam(input);
  }

  listNamesByIds(input: projectContractModule.ProjectNamesByIdsInput): Promise<ProjectIdentity[]> {
    return this.#projectService.listNamesByIds(input);
  }

  countUsage(input: {
    organizationIds: readonly string[];
    since?: number;
  }): Promise<ProjectUsageCount> {
    return this.#projectService.countUsage(input);
  }

  countWithTraces(input: { organizationId: string }): Promise<number> {
    return this.#projectService.countWithTraces(input);
  }

  listAllIds(
    input?: projectContractModule.ProjectIdPageInput,
  ): Promise<projectContractModule.ProjectIdPage> {
    return this.#projectService.listAllIds(input);
  }

  listAllWithOrganization(
    input?: projectContractModule.ProjectIdPageInput,
  ): Promise<projectContractModule.ProjectOrganizationPage> {
    return this.#projectService.listAllWithOrganization(input);
  }

  listAllWithPrivateS3(
    input?: projectContractModule.ProjectIdPageInput,
  ): Promise<projectContractModule.ProjectPrivateS3Page> {
    return this.#projectService.listAllWithPrivateS3(input);
  }

  listLwqlKeys(
    input?: projectContractModule.ProjectIdPageInput,
  ): Promise<projectContractModule.ProjectLwqlKeyPage> {
    return this.#projectService.listLwqlKeys(input);
  }

  findLwqlKeysByOrganization(
    input: projectContractModule.ProjectLwqlKeysByOrganizationInput,
  ): Promise<projectContractModule.ProjectLwqlKey[]> {
    return this.#projectService.findLwqlKeysByOrganization(input);
  }

  findSharedProjectSlugs(input: {
    organizationId: string;
    memberUserId?: string;
    limit: number;
  }): Promise<string[]> {
    return this.#projectService.findSharedProjectSlugs(input);
  }

  listIdsByOrganization(
    input: projectContractModule.ProjectIdsByOrganizationInput,
  ): Promise<string[]> {
    return this.#projectService.listIdsByOrganization(input);
  }

  findLiveNonGovernanceIdsByOrganization(
    input: projectContractModule.LiveProjectIdsByOrganizationInput,
  ): Promise<string[]> {
    return this.#projectService.findLiveNonGovernanceIdsByOrganization(input);
  }

  findLiveBySlug(
    input: Readonly<{ slug: string; organizationId: string }>,
  ): Promise<projectContractModule.Project[]> {
    return this.#projectService.findLiveBySlug(input);
  }

  findLiveByRef(
    input: Readonly<{ projectRef: string; organizationId: string }>,
  ): Promise<projectContractModule.Project[]> {
    return this.#projectService.findLiveByRef(input);
  }

  async create(
    input: Readonly<{
      organizationId: string;
      teamId?: string | undefined;
      newTeamName?: string | undefined;
      name: string;
      language: string;
      framework: string;
      kind?: "application" | "aggregate" | undefined;
      aggregateRule?: AggregateRule | undefined;
    }>,
    by: Readonly<{ id: string }>,
  ): Promise<Project> {
    // Checked before the team is created, so a refused aggregate writes nothing.
    const kindFields = await this.#aggregates.createFields({
      organizationId: input.organizationId,
      kind: input.kind,
      aggregateRule: input.aggregateRule,
      by,
    });
    return this.#operations.create(
      {
        organizationId: input.organizationId,
        teamId: input.teamId,
        newTeamName: input.newTeamName,
        name: input.name,
        language: input.language,
        framework: input.framework,
        ...kindFields,
      },
      by,
    );
  }

  updateAggregateRule(input: {
    projectId: string;
    aggregateRule: AggregateRule;
    by: Readonly<{ id: string }>;
  }): Promise<AggregateRuleMembers> {
    return this.#aggregates.updateRule(input);
  }

  aggregateMemberCandidates(input: {
    organizationId: string;
    by: Readonly<{ id: string }>;
  }): Promise<AggregateMemberCandidate[]> {
    return this.#aggregates.candidateMembers(input);
  }

  personalPrivacy(input: {
    organizationId: string;
    projectId?: string | undefined;
    projectSlug?: string | undefined;
    by: Readonly<{ id: string }>;
  }): Promise<ProjectPersonalPrivacy> {
    return this.#personalPrivacy.describe(input);
  }

  findAggregate(input: { aggregateProjectId: string }): Promise<StoredAggregateProject[]> {
    return this.#aggregateReads.findAggregate(input);
  }

  findLiveAggregateIds(input: { organizationId: string }): Promise<string[]> {
    return this.#aggregateReads.findLiveAggregateIds(input);
  }

  findAllLiveAggregates(): Promise<LiveAggregate[]> {
    return this.#aggregateReads.findAllLiveAggregates();
  }

  findPersonalProjectIds(input: {
    organizationId: string;
    ownerUserIds?: readonly string[];
  }): Promise<string[]> {
    return this.#aggregateReads.findPersonalProjectIds(input);
  }

  findReadableProjectIds(input: {
    organizationId: string;
    projectIds: readonly string[];
  }): Promise<string[]> {
    return this.#aggregateReads.findReadableProjectIds(input);
  }

  findCandidateMembers(input: { organizationId: string }): Promise<AggregateMemberCandidate[]> {
    return this.#aggregateReads.findCandidateMembers(input);
  }

  updateSettings(
    input: Readonly<UpdateProjectInput & { projectId: string }>,
    by: Readonly<{ id: string }>,
  ): Promise<Project> {
    return this.#operations.updateSettings(input, by);
  }

  setTraceSharing(input: SetTraceSharingInput): Promise<void> {
    return this.#operations.setTraceSharing(input);
  }

  archive(input: Readonly<{ projectId: string }>): Promise<{ alreadyArchived: boolean }> {
    return this.#operations.archive(input);
  }

  findIdByLegacyApiKey(input: Readonly<{ token: string }>): Promise<string | null> {
    return this.#projectService.findIdByLegacyApiKey(input);
  }

  revokeLegacyApiKeysForSuspension(
    input: RevokeLegacyApiKeysForSuspensionInput,
  ): Promise<LegacyApiKeysRetired> {
    return this.#operations.revokeLegacyApiKeysForSuspension(
      revokeLegacyApiKeysForSuspensionInputSchema.parse(input),
    );
  }

  markLegacyApiKeyUsed(input: Readonly<{ projectId: string }>): Promise<void> {
    return this.#projectService.markLegacyApiKeyUsed(input);
  }

  markLegacyApiKeyRefused(input: Readonly<{ projectId: string }>): Promise<void> {
    return this.#legacyKeyNotices.markRefused(input);
  }

  /** Both kill switches a trace share is minted under, read off this module's rows. */
  findTraceSharingConfig(
    input: Readonly<{ projectId: string }>,
  ): Promise<TraceSharingConfig | null> {
    return this.#projectService.findTraceSharingConfig(input.projectId);
  }

  findPersonalWorkspaceOwner(
    input: Readonly<{ organizationId: string; scopeId: string }>,
  ): Promise<{ ownerUserId: string | null } | null> {
    return this.#projectService.findPersonalWorkspaceOwner(input);
  }

  touchCodingAgentPullRequestSeen(input: { projectId: string; at: Instant }): Promise<void> {
    return this.#projectService.touchCodingAgentPullRequestSeen({
      projectId: input.projectId,
      at: input.at,
    });
  }

  touchCodingAgentSessionSeen(input: { projectId: string; at: Instant }): Promise<void> {
    return this.#projectService.touchCodingAgentSessionSeen({
      projectId: input.projectId,
      at: input.at,
    });
  }

  findInternal(input: InternalProjectQuery): Promise<InternalProject | null> {
    return this.#projectService.findInternal(input);
  }

  findInternalIds(input: { kind: InternalProjectKind }): Promise<string[]> {
    return this.#projectService.findInternalIds(input);
  }

  ensureInternal(input: InternalProjectQuery): Promise<InternalProject> {
    return this.#projectService.ensureInternal(input);
  }

  findIdentity(id: string, options?: FindIdentityOptions): Promise<ProjectIdentity | null> {
    return this.#projectService.findIdentity(id, options);
  }

  listActiveByScopes(input: ActiveProjectsByScopesInput): Promise<ActiveProjectsByScopes> {
    return this.#projectService.listActiveByScopes(input);
  }

  updateMetadata(input: UpdateProjectMetadataInput): Promise<void> {
    return this.#projectService.updateMetadata(input);
  }

  resolveOrgAdmin(projectId: string): Promise<OrgAdminResolution> {
    return this.#projectService.resolveOrgAdmin(projectId);
  }

  resolveTraceDestination(input: TraceDestinationInput): Promise<TraceDestinationDecision> {
    return this.#projectService.resolveTraceDestination(input);
  }

  findTraceDestination(projectId: string): Promise<TraceDestinationProject | null> {
    return this.#projectService.findTraceDestination(projectId);
  }

  listTraceDestinations(projectIds: string[]): Promise<TraceDestinationProject[]> {
    return this.#projectService.listTraceDestinations(projectIds);
  }
}
