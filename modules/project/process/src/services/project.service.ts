import type { PrincipalRef } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  type FindIdentityOptions,
  activeProjectsByScopesInputSchema,
  projectPaginationSchema,
  liveProjectIdsByOrganizationInputSchema,
  projectIdsByOrganizationInputSchema,
  projectNamesByIdsInputSchema,
  projectPresenceInputSchema,
  type ActiveProjectsByScopes,
  type ActiveProjectsByScopesInput,
  type InternalProject,
  type LiveProjectIdsByOrganizationInput,
  type InternalProjectKind,
  type InternalProjectQuery,
  type OrgAdminResolution,
  type PaginatedProjects,
  type ArchivedProject,
  type Project,
  type ProjectIdentity,
  type ProjectPath,
  type ProjectWithTeam,
  type SearchProjectsResult,
  type TraceSharingConfig,
  type TraceDestinationDecision,
  type TraceDestinationInput,
  type TraceDestinationProject,
  type UpdateProjectInput,
  ProjectNotFoundError,
  type ProjectIdPage,
  type ProjectIdPageInput,
  type ProjectLwqlKey,
  type ProjectLwqlKeyPage,
  type ProjectLwqlKeysByOrganizationInput,
  type ProjectNamesByIdsInput,
  type ProjectOrganizationPage,
  type ProjectOrganizationRef,
  type ProjectPrivateS3Page,
  type ProjectUsageCount,
  type AggregateRule,
  type ProjectKind,
} from "@langwatch/project-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type {
  LegacyApiKeyRefusal,
  LiveLegacyKey,
  ProjectRepository,
} from "../repositories/project.repository.ts";
import { codingAgentActivityStaleBefore } from "../rules/coding-agent-activity.rules.ts";
import { isLegacyKeyRevoked } from "../rules/legacy-project-key.rules.ts";
import type { ProjectCreatedNoticeService } from "./project-created-notice.service.ts";
import type { ProjectCredentials } from "./project-credentials.service.ts";
import { ProjectInternalService } from "./project-internal.service.ts";
import { ProjectMetadataService } from "./project-metadata.service.ts";
import { ProjectTraceDestinationService } from "./project-trace-destination.service.ts";
import { ProjectWriteService } from "./project-write.service.ts";

/** The project's own stored objects (attachments, blobs) in whatever object
 * store owns them. Optional: `archive` reaches for it, nothing in this module
 * implements it yet. */
export abstract class ProjectStoredObjects {
  abstract deleteOwnedBy(input: { projectId: string }): Promise<void>;
}

/** Where a read that must not fail the caller reports its cause instead. */
export abstract class ProjectDiagnostics {
  abstract error(context: Record<string, unknown>, message: string): void;
  abstract capture(error: Error, context: Record<string, unknown>): void;
}

export class ProjectService {
  listPaths(input: { projectIds: string[] }): Promise<ProjectPath[]> {
    return this.repository.findPaths(input);
  }

  findProjectsWithDepartments(input: {
    organizationId: string;
    hiddenKinds: readonly string[];
  }): Promise<{ id: string; name: string; departmentId: string | null }[]> {
    return this.repository.findProjectsWithDepartments(input);
  }

  /** A saved assignment is recorded as project's fact, best effort, for data privacy to fold. */
  async assignProjectDepartment(input: {
    organizationId: string;
    projectId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    const assigned = await this.repository.assignProjectDepartment(input);
    if (assigned) await this.created.departmentAssigned({ projectId: input.projectId });
    return assigned;
  }

  private readonly metadata: ProjectMetadataService;
  private readonly writes: ProjectWriteService;
  private readonly internal: ProjectInternalService;
  private readonly traceDestinations: ProjectTraceDestinationService;
  private readonly repository: ProjectRepository;
  private readonly organizations: OrganizationApi;
  private readonly authorization: Pick<AuthzApi, "listUserBindings">;
  private readonly created: ProjectCreatedNoticeService;

  private constructor({
    metadata,
    writes,
    internal,
    traceDestinations,
    repository,
    organizations,
    authorization,
    created,
  }: {
    metadata: ProjectMetadataService;
    writes: ProjectWriteService;
    internal: ProjectInternalService;
    traceDestinations: ProjectTraceDestinationService;
    repository: ProjectRepository;
    organizations: OrganizationApi;
    authorization: Pick<AuthzApi, "listUserBindings">;
    created: ProjectCreatedNoticeService;
  }) {
    this.metadata = metadata;
    this.writes = writes;
    this.internal = internal;
    this.traceDestinations = traceDestinations;
    this.repository = repository;
    this.organizations = organizations;
    this.authorization = authorization;
    this.created = created;
  }

  static create(options: {
    repository: ProjectRepository;
    credentials: ProjectCredentials;
    organizations: OrganizationApi;
    authorization: Pick<AuthzApi, "checkByIds" | "listUserBindings">;
    created: ProjectCreatedNoticeService;
    storedObjects?: ProjectStoredObjects;
    diagnostics?: ProjectDiagnostics;
  }): ProjectService {
    return new ProjectService({
      metadata: ProjectMetadataService.create({
        repository: options.repository,
        ...(options.diagnostics ? { diagnostics: options.diagnostics } : {}),
      }),
      writes: ProjectWriteService.create(options),
      internal: ProjectInternalService.create(options),
      traceDestinations: ProjectTraceDestinationService.create(options),
      repository: options.repository,
      organizations: options.organizations,
      authorization: options.authorization,
      created: options.created,
    });
  }

  findInternal(input: InternalProjectQuery): Promise<InternalProject | null> {
    return this.internal.findInternal(input);
  }

  findInternalIds(input: { kind: InternalProjectKind }): Promise<string[]> {
    return this.internal.findInternalIds(input);
  }

  resolveTraceDestination(input: TraceDestinationInput): Promise<TraceDestinationDecision> {
    return this.traceDestinations.resolveTraceDestination(input);
  }

  findTraceDestination(projectId: string): Promise<TraceDestinationProject | null> {
    return this.traceDestinations.findTraceDestination(projectId);
  }

  listTraceDestinations(projectIds: string[]): Promise<TraceDestinationProject[]> {
    return this.traceDestinations.listTraceDestinations(projectIds);
  }

  ensureInternal(input: InternalProjectQuery): Promise<InternalProject> {
    return this.internal.ensureInternal(input);
  }

  isPresenceEnabled(input: { projectId: string }): Promise<boolean> {
    const parsed = projectPresenceInputSchema.parse(input);

    return this.repository.isPresenceEnabled(parsed.projectId);
  }

  async getById(id: string): Promise<Project> {
    const project = await this.repository.findById(id);
    if (!project) {
      throw new ProjectNotFoundError("Project not found");
    }

    return project;
  }

  async getOrganizationId(projectId: string): Promise<string> {
    const project = await this.getWithTeam(projectId);

    return project.team.organizationId;
  }

  findOrganizationId(projectId: string): Promise<string | undefined> {
    return this.repository.findOrganizationId(projectId);
  }

  findOrganizationIds(input: { projectIds: readonly string[] }): Promise<ProjectOrganizationRef[]> {
    return this.repository.findOrganizationIds(input);
  }

  /**
   * Whether the user belongs to the team that owns this project. The team roster
   * is the organisation's, read here because the project's team is this module's
   * own fact; an absent project is nobody's team.
   */
  async isTeamMember(input: { projectId: string; userId: string }): Promise<boolean> {
    const project = await this.findWithTeam(input.projectId);
    if (!project) return false;

    const teamIds = await this.organizations.findMemberTeamIds({
      organizationId: project.team.organizationId,
      userId: input.userId,
    });
    return teamIds.includes(project.teamId);
  }

  findIdentity(id: string, options?: FindIdentityOptions): Promise<ProjectIdentity | null> {
    return this.repository.findIdentity(id, options);
  }

  findById(projectId: string): Promise<Project | null> {
    return this.metadata.findById(projectId);
  }

  async findSummaryById(projectId: string): Promise<{ name: string; slug: string } | null> {
    const project = await this.repository.findById(projectId);

    return project ? { name: project.name, slug: project.slug } : null;
  }

  getWithTeam(id: string): Promise<ProjectWithTeam> {
    return this.metadata.getWithTeam(id);
  }

  findWithTeam(id: string): Promise<ProjectWithTeam | null> {
    return this.metadata.findWithTeam(id);
  }

  create(input: {
    organizationId: string;
    userId?: string | null;
    teamId?: string;
    newTeamName?: string;
    name: string;
    language: string;
    framework: string;
    /** Already checked by `AggregateProjectService.createFields`. */
    kind?: "aggregate" | undefined;
    aggregateRule?: AggregateRule | undefined;
  }): Promise<Project> {
    return this.writes.create(input);
  }

  update(input: {
    id: string;
    organizationId: string;
    data: UpdateProjectInput;
    by: PrincipalRef;
  }): Promise<Project> {
    return this.writes.update(input);
  }

  archive(input: { id: string; organizationId: string }): Promise<ArchivedProject> {
    return this.writes.archive(input);
  }

  listByOrganization(input: {
    organizationId: string;
    page: number;
    limit: number;
    projectIds?: string[];
    includeGovernance?: boolean;
    hiddenKinds?: ProjectKind[];
    personalWorkspacesOf?: string;
  }): Promise<PaginatedProjects> {
    return this.repository.listAllByOrganization(projectPaginationSchema.parse(input));
  }

  listByTeam(input: {
    organizationId: string;
    teamId: string;
    includeGovernance?: boolean;
  }): Promise<Project[]> {
    return this.repository.findAllByTeam(input);
  }

  listNamesByIds(input: ProjectNamesByIdsInput): Promise<ProjectIdentity[]> {
    const { projectIds, liveOnly = false } = projectNamesByIdsInputSchema.parse(input);

    return this.repository.findNamesByIds({ projectIds: [...new Set(projectIds)], liveOnly });
  }

  countUsage(input: {
    organizationIds: readonly string[];
    since?: number;
  }): Promise<ProjectUsageCount> {
    return this.repository.countUsage(input);
  }

  countWithTraces(input: { organizationId: string }): Promise<number> {
    return this.repository.countWithTraces(input);
  }

  listAllIds(input?: ProjectIdPageInput): Promise<ProjectIdPage> {
    return this.repository.listAllIds(input);
  }

  listAllWithOrganization(input?: ProjectIdPageInput): Promise<ProjectOrganizationPage> {
    return this.repository.listAllWithOrganization(input);
  }

  listAllWithPrivateS3(input?: ProjectIdPageInput): Promise<ProjectPrivateS3Page> {
    return this.repository.listAllWithPrivateS3(input);
  }

  listLwqlKeys(input?: ProjectIdPageInput): Promise<ProjectLwqlKeyPage> {
    return this.repository.listLwqlKeys(input);
  }

  findLwqlKeysByOrganization(input: ProjectLwqlKeysByOrganizationInput): Promise<ProjectLwqlKey[]> {
    return this.repository.findLwqlKeysByOrganization(input);
  }

  /** A member's projects are those its own grants name, at their team or the project itself. */
  async findSharedProjectSlugs({
    organizationId,
    memberUserId,
    limit,
  }: {
    organizationId: string;
    memberUserId?: string;
    limit: number;
  }): Promise<string[]> {
    if (memberUserId === undefined) {
      return this.repository.findSharedProjectSlugs({ organizationId, limit });
    }

    const bindings = await this.authorization.listUserBindings({
      organizationId,
      userId: memberUserId,
    });
    const scopeIds = (scopeType: "TEAM" | "PROJECT") =>
      bindings.filter((binding) => binding.scopeType === scopeType).map(({ scopeId }) => scopeId);
    const member = { teamIds: scopeIds("TEAM"), projectIds: scopeIds("PROJECT") };
    if (member.teamIds.length === 0 && member.projectIds.length === 0) return [];

    return this.repository.findSharedProjectSlugs({ organizationId, member, limit });
  }

  listIdsByOrganization(input: { organizationId: string }): Promise<string[]> {
    const parsed = projectIdsByOrganizationInputSchema.parse(input);

    return this.repository.findIdsByOrganization(parsed.organizationId);
  }

  findLiveNonGovernanceIdsByOrganization(
    input: LiveProjectIdsByOrganizationInput,
  ): Promise<string[]> {
    const parsed = liveProjectIdsByOrganizationInputSchema.parse(input);

    return this.repository.findLiveNonGovernanceIds(parsed);
  }

  findLiveBySlug(input: { slug: string; organizationId: string }): Promise<Project[]> {
    return this.repository.findLiveBySlugInOrganization(input);
  }

  async findLiveByRef(input: { projectRef: string; organizationId: string }): Promise<Project[]> {
    const byId = await this.repository.findLiveByIdInOrganization({
      id: input.projectRef,
      organizationId: input.organizationId,
    });
    if (byId.length > 0) return byId;

    return this.repository.findLiveBySlugInOrganization({
      slug: input.projectRef,
      organizationId: input.organizationId,
    });
  }

  async listActiveByScopes(input: ActiveProjectsByScopesInput): Promise<ActiveProjectsByScopes> {
    const parsed = activeProjectsByScopesInputSchema.parse(input);
    if (!parsed.organizationWide && parsed.teamIds.length === 0 && parsed.projectIds.length === 0) {
      return { data: [], hasMore: false };
    }

    const rows = await this.repository.findActiveByScopes(parsed);

    return {
      data: rows.slice(0, parsed.limit),
      hasMore: rows.length > parsed.limit,
    };
  }

  updateMetadata(input: {
    id: string;
    data: { firstMessage: boolean; integrated: boolean; language: string };
  }): Promise<void> {
    return this.metadata.updateMetadata(input);
  }

  touchCodingAgentSessionSeen(input: { projectId: string; at: Instant }): Promise<void> {
    return this.repository.touchCodingAgentSessionSeen({
      ...input,
      staleBefore: codingAgentActivityStaleBefore(input.at),
    });
  }

  touchCodingAgentPullRequestSeen(input: { projectId: string; at: Instant }): Promise<void> {
    return this.repository.touchCodingAgentPullRequestSeen({
      ...input,
      staleBefore: codingAgentActivityStaleBefore(input.at),
    });
  }

  searchByQuery(input: {
    query: string;
    organizationId?: string;
    limit?: number;
  }): Promise<SearchProjectsResult[]> {
    return this.repository.searchByQuery(input);
  }

  /**
   * Kept on the `tryGet*` spelling because the dying abstract contract still
   * declares it; the `find*` name a nullable answer earns lives on `ProjectApi`
   * and on the repository below.
   */
  findTraceSharingConfig(projectId: string): Promise<TraceSharingConfig | null> {
    return this.repository.findTraceSharingConfig(projectId);
  }

  resolveOrgAdmin(projectId: string): Promise<OrgAdminResolution> {
    return this.metadata.resolveOrgAdmin(projectId);
  }

  /**
   * The three answers the credential side asks this module for. They live here
   * because the project and team rows are this module's, and a peer that reads
   * them itself would be a second owner of the same tables.
   */
  findIdByLegacyApiKey(input: { token: string }): Promise<string | null> {
    if (isLegacyKeyRevoked(input.token)) return Promise.resolve(null);

    return this.repository.findIdByLegacyApiKey(input);
  }

  markLegacyApiKeyUsed(input: { projectId: string }): Promise<void> {
    return this.repository.markLegacyApiKeyUsed({ ...input, at: nowInstant() });
  }

  markLegacyApiKeyRefused(input: { projectId: string; at: Instant }): Promise<void> {
    return this.repository.markLegacyApiKeyRefused(input);
  }

  closeLegacyApiKeyNotice(input: { projectId: string; at: Instant }): Promise<void> {
    return this.repository.closeLegacyApiKeyNotice(input);
  }

  getLegacyApiKeyRefusal(input: { projectId: string }): Promise<LegacyApiKeyRefusal> {
    return this.repository.getLegacyApiKeyRefusal(input);
  }

  findLegacyApiKeyLastUsedAt(input: { projectId: string }): Promise<Instant | null> {
    return this.repository.findLegacyApiKeyLastUsedAt(input);
  }

  findLiveLegacyKeys(input: { organizationId: string }): Promise<LiveLegacyKey[]> {
    return this.repository.findLiveLegacyKeys(input);
  }

  rotateLegacyApiKey(input: { projectId: string; token: string }): Promise<boolean> {
    return this.repository.rotateLegacyApiKey(input);
  }

  findPersonalWorkspaceOwner(input: {
    organizationId: string;
    scopeId: string;
  }): Promise<{ ownerUserId: string | null } | null> {
    return this.internal.findPersonalWorkspaceOwner(input);
  }
}
