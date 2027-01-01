import type { OnboardingVariant } from "@langwatch/onboarding-contract";
import type { PersonalFeatures } from "@langwatch/organization-contract";
import type {
  FindIdentityOptions,
  AggregateMemberCandidate,
  AggregateRule,
  LiveAggregate,
  StoredAggregateProject,
  ActiveProjectsByScopesInput,
  CreateProjectInput,
  InternalProject,
  InternalProjectKind,
  PaginatedProjects,
  ArchivedProject,
  Project,
  ProjectIdentity,
  ProjectPath,
  ProjectWithTeam,
  SearchProjectsResult,
  TraceSharingConfig,
  TraceDestinationProject,
  UpdateProjectInput,
  UpdateProjectMetadataInput,
  ProjectIdPage,
  ProjectIdPageInput,
  ProjectLwqlKey,
  ProjectLwqlKeyPage,
  ProjectLwqlKeysByOrganizationInput,
  ProjectOrganizationPage,
  ProjectOrganizationRef,
  ProjectPrivateS3Page,
  ProjectUsageCount,
  ProjectKind,
} from "@langwatch/project-contract";
import type { Instant } from "@langwatch/time";

/** When a project's own legacy key was first refused, and when its owner closed the notice. */
export type LegacyApiKeyRefusal = Readonly<{
  refusedAt: Instant | null;
  noticeClosedAt: Instant | null;
}>;

/** A project as a slug change reads it: who it is, what it is called and its address. */
export type ProjectSlugHolder = Readonly<{ id: string; name: string; slug: string }>;

/** How a slug move ended: moved, the project no longer held `from`, or another holds `to`. */
export type ProjectSlugMove = "moved" | "gone" | "taken";

/** One project's legacy key column and the digest stored beside it, for the digest backfill. */
export type LegacyKeyRow = Readonly<{
  projectId: string;
  apiKey: string;
  apiKeyHash: string | null;
}>;

/** A live project whose legacy `apiKey` still authenticates; never the key itself. */
export type LiveLegacyKey = Readonly<{
  projectId: string;
  /** The owning team, so a standing decision needs no lineage read of its own. */
  teamId: string;
  projectName: string;
  projectSlug: string;
  /** Only a personal project's own old key can be refused for its owner (ADR-002). */
  isPersonal: boolean;
  lastUsedAt: Instant | null;
}>;

export type TouchCodingAgentActivityInput = {
  projectId: string;
  at: Instant;
  staleBefore: Instant;
};

export interface ProjectWithOrgAdmin {
  firstMessage: boolean;
  organizationId: string | null;
  adminUserId: string | null;
  /** Which onboarding the organization went through; null before the experiment. */
  onboardingVariant: OnboardingVariant | null;
  /** When the organization was created, for milestones measured in days since signup. */
  organizationCreatedAt: Instant | null;
}

/**
 * One stored project as the project data steps read it (the facts step and the history listing),
 * with its organization's oldest admin.
 */
export type ProjectBackfillRow = Readonly<{
  id: string;
  createdAt: Instant;
  organizationId: string;
  teamId: string;
  isPersonal: boolean;
  departmentId: string | null;
  presenceEnabled: boolean;
  isArchived: boolean;
  adminUserId: string | null;
  /** A personal project's owner; null for a shared project. */
  ownerUserId: string | null;
  firstMessage: boolean;
}>;

/**
 * One row of the projects table for the data steps: a whole project, or an orphan whose team or
 * organization is gone, so nothing can be recorded for it.
 */
export type ProjectBackfillEntry =
  | Readonly<{ kind: "whole"; project: ProjectBackfillRow }>
  | Readonly<{ kind: "orphan"; id: string }>;

/** Persistence owned by the Project module. It never crosses into a caller. */
export interface ProjectRepository {
  findPaths(input: { projectIds: string[] }): Promise<ProjectPath[]>;
  findProjectsWithDepartments(input: {
    organizationId: string;
    hiddenKinds: readonly string[];
  }): Promise<{ id: string; name: string; departmentId: string | null }[]>;
  assignProjectDepartment(input: {
    organizationId: string;
    projectId: string;
    departmentId: string | null;
  }): Promise<boolean>;
  findInternalByOrganization(input: {
    organizationId: string;
    kind: InternalProjectKind;
  }): Promise<InternalProject | null>;
  findInternalBySlug(slug: string): Promise<InternalProject | null>;
  /** The project holding exactly this slug, archived ones included; empty when none does. */
  findSlugHolders(input: { slug: string }): Promise<ProjectSlugHolder[]>;
  /** Moves a project from one slug to another, only while it still holds `from`. */
  replaceSlug(input: { projectId: string; from: string; to: string }): Promise<ProjectSlugMove>;
  findLiveInternalIds(input: { kind: InternalProjectKind }): Promise<string[]>;
  createInternalOrFindWinner(input: {
    id: string;
    name: string;
    slug: string;
    apiKey: string;
    teamId: string;
    kind: InternalProjectKind;
    framework: string;
  }): Promise<InternalProject>;
  isPresenceEnabled(projectId: string): Promise<boolean>;

  findById(id: string): Promise<Project | null>;
  findOrganizationId(projectId: string): Promise<string | undefined>;
  /** Each project that exists, archived included, with its team's organisation. */
  findOrganizationIds(input: { projectIds: readonly string[] }): Promise<ProjectOrganizationRef[]>;
  findWithTeam(id: string): Promise<ProjectWithTeam | null>;
  /** `findWithTeam` for many projects in one read; archived and unknown ones are left out. */
  findLiveWithTeamByIds(ids: readonly string[]): Promise<ProjectWithTeam[]>;
  updateMetadata(input: UpdateProjectMetadataInput): Promise<void>;
  touchCodingAgentSessionSeen(input: TouchCodingAgentActivityInput): Promise<void>;
  touchCodingAgentPullRequestSeen(input: TouchCodingAgentActivityInput): Promise<void>;
  findWithOrgAdmin(id: string): Promise<ProjectWithOrgAdmin | null>;
  /** Every project, archived ones included, in id order after `afterId`; empty at the end. */
  findBackfillPage(input: {
    afterId: string | null;
    limit: number;
  }): Promise<ProjectBackfillEntry[]>;
  findTraceSharingConfig(id: string): Promise<TraceSharingConfig | null>;
  searchByQuery(input: {
    query: string;
    organizationId?: string;
    limit?: number;
  }): Promise<SearchProjectsResult[]>;
  create(input: CreateProjectInput): Promise<Project>;
  update(input: { id: string; organizationId: string; data: UpdateProjectInput }): Promise<Project>;
  archive(input: { id: string; organizationId: string }): Promise<ArchivedProject>;
  listAllByOrganization(input: {
    organizationId: string;
    page: number;
    limit: number;
    projectIds?: string[];
    includeGovernance?: boolean;
    hiddenKinds?: ProjectKind[];
    /** Leaves out personal workspaces of anyone but this user; absent lists them all. */
    personalWorkspacesOf?: string;
  }): Promise<PaginatedProjects>;
  findAllByTeam(input: {
    organizationId: string;
    teamId: string;
    includeGovernance?: boolean;
  }): Promise<Project[]>;
  findNamesByIds(input: {
    projectIds: string[];
    /** Leaves archived projects out. */
    liveOnly: boolean;
  }): Promise<ProjectIdentity[]>;
  findIdentity(id: string, options?: FindIdentityOptions): Promise<ProjectIdentity | null>;
  findIdsByOrganization(organizationId: string): Promise<string[]>;
  findLiveNonGovernanceIds(input: {
    organizationId: string;
    includeArchived: boolean;
  }): Promise<string[]>;
  findLiveByIdInOrganization(input: { id: string; organizationId: string }): Promise<Project[]>;
  findLiveBySlugInOrganization(input: { slug: string; organizationId: string }): Promise<Project[]>;
  findActiveByScopes(input: ActiveProjectsByScopesInput): Promise<Project[]>;
  findBySlugInTeam(input: { slug: string; teamId: string }): Promise<Project | null>;
  findLiveTraceDestination(input: {
    organizationId: string;
    projectId: string;
  }): Promise<TraceDestinationProject | null>;
  findOldestGovernanceTraceDestination(
    organizationId: string,
  ): Promise<TraceDestinationProject | null>;
  countLiveNonGovernanceProjects(organizationId: string): Promise<number>;
  findTraceDestination(projectId: string): Promise<TraceDestinationProject | null>;
  findTraceDestinations(projectIds: string[]): Promise<TraceDestinationProject[]>;
  /**
   * The live project holding this legacy key, found by its digest; a key with no digest yet is
   * found by the column and gets one, and a digest the column no longer matches is cleared.
   */
  findIdByLegacyApiKey(input: { token: string }): Promise<string | null>;
  /** Every project, archived ones included, ordered by id, after `afterProjectId`. */
  findLegacyKeyPage(input: {
    afterProjectId: string | null;
    limit: number;
  }): Promise<LegacyKeyRow[]>;
  /** Writes the digest `apiKey` calls for, only while the row still holds that key. */
  storeLegacyKeyHash(input: { projectId: string; apiKey: string }): Promise<boolean>;
  markLegacyApiKeyUsed(input: { projectId: string; at: Instant }): Promise<void>;
  /** Stamps the first refusal of the project's own legacy key; a stamped one is left alone. */
  markLegacyApiKeyRefused(input: { projectId: string; at: Instant }): Promise<void>;
  /** Stamps when the owner closed the refusal notice; a closed one is left alone. */
  closeLegacyApiKeyNotice(input: { projectId: string; at: Instant }): Promise<void>;
  /** The refusal and the notice's closing, as stamped; throws when the project is not there. */
  getLegacyApiKeyRefusal(input: { projectId: string }): Promise<LegacyApiKeyRefusal>;
  /** When the legacy key last authenticated, or nothing when no use was stamped. */
  findLegacyApiKeyLastUsedAt(input: { projectId: string }): Promise<Instant | null>;
  /** Live legacy keys in the organisation, excluding UNMANAGED_PROJECT_KEY_KINDS. */
  findLiveLegacyKeys(input: { organizationId: string }): Promise<LiveLegacyKey[]>;
  /** False when no live row took the write, which is how the caller learns nothing rotated. */
  rotateLegacyApiKey(input: { projectId: string; token: string }): Promise<boolean>;
  /** Creates a team's personal project once and answers its id; a second call creates nothing. */
  createPersonal(input: {
    id: string;
    slug: string;
    apiKey: string;
    teamId: string;
    ownerUserId: string;
  }): Promise<string>;
  /** Archives the live personal projects in these teams; a second call changes nothing. */
  archivePersonalInTeams(input: { teamIds: string[]; archivedAt: Instant }): Promise<void>;
  /** Revives this team's archived personal projects, answering their ids; a repeat revives none. */
  revivePersonalInTeam(input: { teamId: string }): Promise<string[]>;
  /** Stores a personal project's feature switches; a shared project is left untouched. */
  updatePersonalFeatures(input: { projectId: string; features: PersonalFeatures }): Promise<void>;
  /** Main `personal-team-scope.ts:90-97`: a personal project's owner, archived or not. */
  findPersonalProjectOwner(input: {
    organizationId: string;
    scopeId: string;
  }): Promise<{ ownerUserId: string | null } | null>;
  /** The usage report's counts; the caller never passes an empty organization list. */
  countUsage(input: {
    organizationIds: readonly string[];
    since?: number;
  }): Promise<ProjectUsageCount>;
  countWithTraces(input: { organizationId: string }): Promise<number>;
  /** `member` keeps the projects under these teams or with these ids; absent keeps every one. */
  findSharedProjectSlugs(input: {
    organizationId: string;
    member?: { teamIds: readonly string[]; projectIds: readonly string[] };
    limit: number;
  }): Promise<string[]>;
  /** Every project id, archived included, ordered by id and paged by cursor. */
  listAllIds(input?: ProjectIdPageInput): Promise<ProjectIdPage>;
  /**
   * Every project with its team's organisation, archived included, paged like `listAllIds`; a
   * project whose team is gone is named in `orphanIds` instead.
   */
  listAllWithOrganization(input?: ProjectIdPageInput): Promise<ProjectOrganizationPage>;
  listAllWithPrivateS3(input?: ProjectIdPageInput): Promise<ProjectPrivateS3Page>;
  listLwqlKeys(input?: ProjectIdPageInput): Promise<ProjectLwqlKeyPage>;
  findLwqlKeysByOrganization(input: ProjectLwqlKeysByOrganizationInput): Promise<ProjectLwqlKey[]>;
  /** Replaces a live aggregate's validated rule; `ProjectNotFoundError` when none has the id. */
  updateAggregateRule(input: {
    id: string;
    organizationId: string;
    aggregateRule: AggregateRule;
  }): Promise<Project>;
  findPersonalProjectIds(input: {
    organizationId: string;
    ownerUserIds?: readonly string[];
  }): Promise<string[]>;
  findReadableProjectIds(input: {
    organizationId: string;
    projectIds: readonly string[];
  }): Promise<string[]>;
  findCandidateMembers(input: { organizationId: string }): Promise<AggregateMemberCandidate[]>;
  findAggregate(input: { aggregateProjectId: string }): Promise<StoredAggregateProject[]>;
  findLiveAggregateIds(input: { organizationId: string }): Promise<string[]>;
  findAllLiveAggregates(): Promise<LiveAggregate[]>;
}
