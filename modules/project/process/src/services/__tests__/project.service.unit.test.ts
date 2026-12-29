import { ProjectPermissionDeniedError, type AuthzPermission } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  OrganizationHasNoTeamError,
  type OrganizationApi,
  type AddOrganizationTeamMemberInput,
  type CreateOrganizationTeamInput,
  type OrganizationBillingProfile,
  type OrganizationTeam,
  TeamNotFoundError,
} from "@langwatch/organization-contract";
import {
  DestinationTeamNotFoundError,
  GovernanceProjectProtectedError,
  GOVERNANCE_PROJECT_ROUTE_REFUSAL,
  PersonalProjectProtectedError,
  PersonalWorkspaceBoundaryError,
  PROJECT_KIND,
  ProjectNotFoundError,
  projectSchema,
  type InternalProject,
  type Project,
  type ProjectIdentity,
  type ProjectLwqlKey,
  type ProjectWithTeam,
  type TraceDestinationProject,
} from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  LegacyApiKeyRefusal,
  ProjectBackfillEntry,
  ProjectRepository,
  ProjectSlugMove,
} from "../../repositories/project.repository.ts";
import { ProjectCreatedNoticeService } from "../project-created-notice.service.ts";
import { ProjectCredentials } from "../project-credentials.service.ts";
import { ProjectService } from "../project.service.ts";

const project: InternalProject = {
  id: "governance-project",
  name: "Governance (internal)",
  slug: "governance-org",
  teamId: "oldest-team",
  kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
  archivedAtMs: null,
  traceSharingEnabled: false,
};

const applicationProject: Project = projectSchema.parse({
  id: "project_1",
  name: "Application",
  slug: "application-abc123",
  apiKey: "api-key",
  lwqlKey: "lwql-key",
  teamId: "team_1",
  language: "typescript",
  framework: "langchain",
  kind: PROJECT_KIND.APPLICATION,
  firstMessage: false,
  integrated: false,
  createdAt: new Date("2025-01-01T00:00:00Z"),
  updatedAt: new Date("2025-01-01T00:00:00Z"),
  userLinkTemplate: null,
  traceSharingEnabled: true,
  presenceEnabled: true,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  archivedAt: null,
  isPersonal: false,
  ownerUserId: null,
  personalFeatures: {},
  departmentId: null,
  langyEgressAllowlist: null,
  lastCodingAgentSessionAt: null,
  lastCodingAgentPullRequestAt: null,
});

const traceDestination = {
  id: "trace_project",
  teamId: "trace_team",
  apiKey: "trace-api-key",
  archivedAt: null,
  kind: PROJECT_KIND.APPLICATION,
};

const governanceTraceDestination = {
  ...traceDestination,
  kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
};

const projectWithTeam = (overrides: Partial<ProjectWithTeam> = {}): ProjectWithTeam => ({
  ...applicationProject,
  team: {
    id: "team_1",
    name: "Team",
    slug: "team",
    organizationId: "org",
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    departmentId: null,
  },
  ...overrides,
});

class StubRepository implements ProjectRepository {
  archivePersonalInTeams(): Promise<void> {
    return Promise.resolve();
  }

  revivePersonalInTeam(): Promise<string[]> {
    return Promise.resolve([]);
  }

  createPersonal(): Promise<string> {
    return Promise.resolve("project-personal");
  }

  updatePersonalFeatures(): Promise<void> {
    return Promise.resolve();
  }

  findPaths = vi.fn(async () => []);
  findProjectsWithDepartments = vi.fn(async () => []);
  assignProjectDepartment = vi.fn(async () => false);
  existing: InternalProject | null = null;
  findInternalByOrganization = vi.fn(async () => this.existing);
  findInternalBySlug = vi.fn(async (_slug: string): Promise<InternalProject | null> => null);
  findSlugHolders = vi.fn(async () => []);
  replaceSlug = vi.fn(async (): Promise<ProjectSlugMove> => "gone");
  findLiveInternalIds = vi.fn(async (_input: { kind: string }): Promise<string[]> => []);
  createInternalOrFindWinner = vi.fn(async () => project);
  isPresenceEnabled = vi.fn(async () => true);
  findBySlugInTeam = vi.fn(async () => null);
  findAllByTeam = vi.fn(async () => [applicationProject]);
  findNamesByIds = vi.fn<ProjectRepository["findNamesByIds"]>(async () => []);
  findIdentity = vi.fn<(id: string) => Promise<ProjectIdentity | null>>(async () => null);
  findIdsByOrganization = vi.fn<(organizationId: string) => Promise<string[]>>(async () => []);
  findLiveNonGovernanceIds = vi.fn<
    (input: { organizationId: string; includeArchived: boolean }) => Promise<string[]>
  >(async () => []);
  findLiveByIdInOrganization = vi.fn(async (): Promise<Project[]> => []);
  findLiveBySlugInOrganization = vi.fn(async (): Promise<Project[]> => []);
  countUsage = vi.fn(async () => ({ projects: 0, updatedProjects: 0 }));
  countWithTraces = vi.fn(async () => 0);
  findSharedProjectSlugs = vi.fn(async (): Promise<string[]> => []);
  listAllIds = vi.fn(async () => ({ ids: [], next: null }));
  listAllWithOrganization = vi.fn(async () => ({ projects: [], orphanIds: [], next: null }));
  listAllWithPrivateS3 = vi.fn(async () => ({ projects: [], next: null }));
  listLwqlKeys = vi.fn(async () => ({ projects: [], next: null }));
  findLwqlKeysByOrganization = vi.fn(async (): Promise<ProjectLwqlKey[]> => []);
  create = vi.fn(async () => applicationProject);
  findById = vi.fn(async () => applicationProject);
  findOrganizationId = vi.fn<(projectId: string) => Promise<string | undefined>>(async () => "org");
  findOrganizationIds = vi.fn(async () => []);
  findWithTeam = vi.fn<(id: string) => Promise<ProjectWithTeam | null>>(async () => null);
  findLiveWithTeamByIds = vi.fn<(ids: readonly string[]) => Promise<ProjectWithTeam[]>>(
    async () => [],
  );
  updateMetadata = vi.fn(async () => undefined);
  touchCodingAgentSessionSeen = vi.fn(async () => undefined);
  touchCodingAgentPullRequestSeen = vi.fn(async () => undefined);
  findWithOrgAdmin = vi.fn(async () => null);
  findBackfillPage = vi.fn(async (): Promise<ProjectBackfillEntry[]> => []);
  findTraceSharingConfig = vi.fn(async () => null);
  searchByQuery = vi.fn(async () => []);
  update = vi.fn(async () => applicationProject);
  archive = vi.fn(async () => ({ ...applicationProject, archivedAt: new Date(0) }));
  listAllByOrganization = vi.fn(async () => ({
    data: [applicationProject],
    pagination: { page: 1, limit: 50, total: 1 },
  }));
  findActiveByScopes = vi.fn(async () => [applicationProject]);
  findLiveTraceDestination = vi.fn(
    async (_input: {
      organizationId: string;
      projectId: string;
    }): Promise<TraceDestinationProject | null> => null,
  );
  findOldestGovernanceTraceDestination = vi.fn(
    async (_organizationId: string): Promise<TraceDestinationProject | null> => null,
  );
  countLiveNonGovernanceProjects = vi.fn(async () => 0);
  findTraceDestination = vi.fn(async () => null);
  findTraceDestinations = vi.fn(async () => []);
  findIdByLegacyApiKey = vi.fn(async (): Promise<string | null> => null);
  markLegacyApiKeyUsed = vi.fn(async (): Promise<void> => undefined);
  findLegacyApiKeyLastUsedAt = vi.fn(async () => null);
  // No test here writes the refusal notice: an unplanned call fails by name.
  markLegacyApiKeyRefused = vi.fn(async (): Promise<void> =>
    unconfigured("markLegacyApiKeyRefused"),
  );
  closeLegacyApiKeyNotice = vi.fn(async (): Promise<void> =>
    unconfigured("closeLegacyApiKeyNotice"),
  );
  getLegacyApiKeyRefusal = vi.fn(async (): Promise<LegacyApiKeyRefusal> =>
    unconfigured("getLegacyApiKeyRefusal"),
  );
  findLiveLegacyKeys = vi.fn(async () => []);
  rotateLegacyApiKey = vi.fn(async () => true);
  findLegacyKeyPage = vi.fn(async () => []);
  storeLegacyKeyHash = vi.fn(async () => true);
  findPersonalProjectOwner = vi.fn(
    async (): Promise<{ ownerUserId: string | null } | null> => null,
  );
  updateAggregateRule = vi.fn(async () => applicationProject);
  findPersonalProjectIds = vi.fn(async (): Promise<string[]> => []);
  findReadableProjectIds = vi.fn(async (): Promise<string[]> => []);
  findCandidateMembers = vi.fn(async () => []);
  findAggregate = vi.fn(async () => []);
  findLiveAggregateIds = vi.fn(async (): Promise<string[]> => []);
  findAllLiveAggregates = vi.fn(async () => []);
}

function unconfigured(operation: string): never {
  throw new Error(`${operation} is not configured in this test`);
}

class StubOrganizationService {
  teamId: string | null = "oldest-team";
  findActiveTeam = vi.fn<
    (input: { teamId: string; organizationId: string }) => Promise<{
      id: string;
      isPersonal: boolean;
    } | null>
  >(async () => ({ id: "team_1", isPersonal: false }));
  readonly createdTeams: CreateOrganizationTeamInput[] = [];
  readonly addedTeamMembers: AddOrganizationTeamMemberInput[] = [];
  findMemberTeamIds = vi.fn<
    (input: { organizationId: string; userId: string }) => Promise<string[]>
  >(async () => []);

  readonly staffedTeams: {
    input: Parameters<OrganizationApi["createTeamWithMembers"]>[0];
    by: Parameters<OrganizationApi["createTeamWithMembers"]>[1];
  }[] = [];

  getOrganizationMembers(): Promise<string[]> {
    return Promise.resolve([]);
  }

  memberOrganizationIds(): Promise<string[]> {
    return Promise.resolve([]);
  }

  isMember(): Promise<boolean> {
    return Promise.resolve(false);
  }

  getSettings(): never {
    throw new Error("not used by this test");
  }

  readGuidedOnboardingState(): never {
    throw new Error("not used by this test");
  }

  writeGuidedOnboardingState(): never {
    throw new Error("not used by this test");
  }

  organizationIdsForMember(): never {
    throw new Error("not used by this test");
  }

  updateSettings(): never {
    throw new Error("not used by this test");
  }

  getOrganizationIdByTeamId(): never {
    throw new Error("not used by this test");
  }

  async getOldestTeamId(): Promise<string> {
    if (!this.teamId) throw new OrganizationHasNoTeamError("org");
    return this.teamId;
  }

  getBillingProfile(): Promise<OrganizationBillingProfile> {
    throw new Error("not used by this test");
  }

  ensurePersonalWorkspace(): Promise<never> {
    throw new Error("not used by this test");
  }

  getPersonalWorkspace(): Promise<never> {
    throw new Error("not used by this test");
  }

  getPersonalWorkspaceFeatures(): Promise<never> {
    throw new Error("not used by this test");
  }

  enableAllPersonalWorkspaceFeatures(): Promise<never> {
    throw new Error("not used by this test");
  }

  disableAllPersonalWorkspaceFeatures(): Promise<never> {
    throw new Error("not used by this test");
  }

  getTeam(): Promise<never> {
    throw new Error("not used by this test");
  }

  listTeams(): Promise<never> {
    throw new Error("not used by this test");
  }

  createTeam(input: CreateOrganizationTeamInput): Promise<OrganizationTeam> {
    this.createdTeams.push(input);
    return Promise.resolve({
      id: "team_new",
      name: input.name,
      slug: "new-team",
      organizationId: input.organizationId,
      isPersonal: false,
      ownerUserId: null,
      archivedAt: null,
      createdAt: new Date(1),
      updatedAt: new Date(1),
    });
  }

  updateTeam(): Promise<never> {
    throw new Error("not used by this test");
  }

  archiveTeam(): Promise<never> {
    throw new Error("not used by this test");
  }

  addTeamMember(input: AddOrganizationTeamMemberInput): Promise<void> {
    this.addedTeamMembers.push(input);
    return Promise.resolve();
  }

  removeTeamMember(): Promise<never> {
    throw new Error("not used by this test");
  }

  getTeamById(): Promise<never> {
    throw new Error("not used by this test");
  }

  getTeamBySlugForMember(): Promise<never> {
    throw new Error("not used by this test");
  }

  getTeamWithMembers(): Promise<never> {
    throw new Error("not used by this test");
  }

  listTeamsWithMembers(): Promise<never> {
    throw new Error("not used by this test");
  }

  createTeamWithMembers(): Promise<never> {
    throw new Error("not used by this test");
  }

  /** What `OrganizationApi.createTeamWithMembers` answers: the team, staffed as asked. */
  staffNewTeam(
    input: Parameters<OrganizationApi["createTeamWithMembers"]>[0],
    by: Parameters<OrganizationApi["createTeamWithMembers"]>[1],
  ): Promise<OrganizationTeam> {
    this.staffedTeams.push({ input, by });
    return this.createTeam({ organizationId: input.organizationId, name: input.name });
  }

  updateTeamWithMembers(): Promise<never> {
    throw new Error("not used by this test");
  }

  listTeamAccess(): Promise<never> {
    throw new Error("not used by this test");
  }

  getGroup(): Promise<never> {
    throw new Error("not used by this test");
  }

  listGroups(): Promise<never> {
    throw new Error("not used by this test");
  }

  listGroupsForMember(): Promise<never> {
    throw new Error("not used by this test");
  }

  createGroup(): Promise<never> {
    throw new Error("not used by this test");
  }

  renameGroup(): Promise<never> {
    throw new Error("not used by this test");
  }

  deleteGroup(): Promise<never> {
    throw new Error("not used by this test");
  }

  addGroupMember(): Promise<never> {
    throw new Error("not used by this test");
  }

  removeGroupMember(): Promise<never> {
    throw new Error("not used by this test");
  }

  listGroupBindings(): Promise<never> {
    throw new Error("not used by this test");
  }

  addGroupGrant(): Promise<never> {
    throw new Error("not used by this test");
  }

  removeGroupGrant(): Promise<never> {
    throw new Error("not used by this test");
  }

  applyGroupEdits(): Promise<never> {
    throw new Error("not used by this test");
  }
}

class FixedCredentials extends ProjectCredentials {
  generateProjectId(): string {
    return "governance-project";
  }

  generateApiKey(): string {
    return "secret-api-key";
  }
}

const MEMBER = { type: "user", id: "user_1" } as const;

type UserBinding = Awaited<ReturnType<AuthzApi["listUserBindings"]>>[number];
const listUserBindings = vi.fn(async (): Promise<UserBinding[]> => []);

const userBinding = ({
  scopeType,
  scopeId,
}: Pick<UserBinding, "scopeType" | "scopeId">): UserBinding => ({
  id: `binding-${scopeId}`,
  organizationId: "org",
  userId: "user_1",
  groupId: null,
  apiKeyId: null,
  role: "CUSTOM",
  customRoleId: "role_1",
  scopeType,
  scopeId,
  createdAt: new Date(0),
  user: null,
  group: null,
  apiKey: null,
  customRole: null,
});

const createService = (
  repository: StubRepository,
  organizations = new StubOrganizationService(),
  created = ProjectCreatedNoticeService.create({
    logger: { error: () => void 0 },
    projects: {
      findWithOrgAdmin: async () => null,
      findWithTeam: async () => null,
    },
  }),
  granted: (permission: AuthzPermission) => boolean = () => true,
): ProjectService =>
  ProjectService.create({
    created,
    authorization: createApiFixture<AuthzApi>({
      checkByIds: async ({ permission }) => ({
        allowed: granted(permission),
        organizationRole: null,
      }),
      listUserBindings,
    }),
    repository,
    credentials: new FixedCredentials(),
    organizations: createApiFixture<OrganizationApi>({
      getOldestTeamId: () => organizations.getOldestTeamId(),
      createTeam: (input) => organizations.createTeam(input),
      addTeamMember: (input) => organizations.addTeamMember(input),
      findMemberTeamIds: (input) => organizations.findMemberTeamIds(input),
      createTeamWithMembers: (input, by) => organizations.staffNewTeam(input, by),
      getTeam: async (input) => {
        const team = await organizations.findActiveTeam(input);
        if (!team) throw new TeamNotFoundError(input.teamId);
        return {
          ...team,
          name: team.id,
          slug: team.id,
          organizationId: input.organizationId,
          ownerUserId: null,
          archivedAt: null,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
      },
    }),
  });

describe("ProjectService", () => {
  /** @scenario "A member's landing projects come from their grants" */
  it("finds a member's shared projects through their team and project grants", async () => {
    const repository = new StubRepository();
    repository.findSharedProjectSlugs.mockResolvedValue(["acme"]);
    listUserBindings.mockResolvedValueOnce([
      userBinding({ scopeType: "TEAM", scopeId: "team_1" }),
      userBinding({ scopeType: "PROJECT", scopeId: "project_1" }),
      userBinding({ scopeType: "ORGANIZATION", scopeId: "org" }),
    ]);

    await expect(
      createService(repository).findSharedProjectSlugs({
        organizationId: "org",
        memberUserId: "user_1",
        limit: 1,
      }),
    ).resolves.toEqual(["acme"]);
    expect(listUserBindings).toHaveBeenCalledWith({ organizationId: "org", userId: "user_1" });
    expect(repository.findSharedProjectSlugs).toHaveBeenCalledWith({
      organizationId: "org",
      member: { teamIds: ["team_1"], projectIds: ["project_1"] },
      limit: 1,
    });
  });

  /** @scenario "A member's landing projects come from their grants" */
  it("offers no project to a member with no team or project grant", async () => {
    const repository = new StubRepository();
    listUserBindings.mockResolvedValueOnce([
      userBinding({ scopeType: "ORGANIZATION", scopeId: "org" }),
    ]);

    await expect(
      createService(repository).findSharedProjectSlugs({
        organizationId: "org",
        memberUserId: "user_1",
        limit: 1,
      }),
    ).resolves.toEqual([]);
    expect(repository.findSharedProjectSlugs).not.toHaveBeenCalled();
  });

  it("resolves a live explicit trace destination without falling back", async () => {
    const repository = new StubRepository();
    repository.findLiveTraceDestination.mockResolvedValue(traceDestination);

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: ["other"],
        traceProjectId: traceDestination.id,
      }),
    ).resolves.toEqual({ outcome: "resolved", project: traceDestination });
    expect(repository.findOldestGovernanceTraceDestination).not.toHaveBeenCalled();
  });

  it("rejects an explicit trace destination outside the live organization", async () => {
    const repository = new StubRepository();

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: [],
        traceProjectId: "missing",
      }),
    ).resolves.toEqual({ outcome: "unknown" });
    expect(repository.findOldestGovernanceTraceDestination).not.toHaveBeenCalled();
  });

  it("uses the only live project scope as the trace destination", async () => {
    const repository = new StubRepository();
    repository.findLiveTraceDestination.mockResolvedValue(traceDestination);

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: [traceDestination.id],
      }),
    ).resolves.toEqual({ outcome: "resolved", project: traceDestination });
  });

  it("uses the oldest governance destination when there is no alternative", async () => {
    const repository = new StubRepository();
    repository.findOldestGovernanceTraceDestination.mockResolvedValue(governanceTraceDestination);

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: [],
      }),
    ).resolves.toEqual({ outcome: "resolved", project: governanceTraceDestination });
  });

  it("reports ambiguity when a governance fallback would hide live alternatives", async () => {
    const repository = new StubRepository();
    repository.findOldestGovernanceTraceDestination.mockResolvedValue(governanceTraceDestination);
    repository.countLiveNonGovernanceProjects.mockResolvedValue(1);

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: ["a", "b"],
      }),
    ).resolves.toEqual({ outcome: "ambiguous", projectScopeCount: 2 });
  });

  it("reports no trace destination when there is no governance project", async () => {
    const repository = new StubRepository();

    await expect(
      createService(repository).resolveTraceDestination({
        organizationId: "org",
        projectScopeIds: [],
      }),
    ).resolves.toEqual({ outcome: "no_destination" });
    expect(repository.countLiveNonGovernanceProjects).not.toHaveBeenCalled();
  });

  /** @scenario "A feature reads an internal project" */
  it("returns the existing internal project without creating", async () => {
    const repository = new StubRepository();
    repository.existing = project;

    await expect(
      createService(repository).ensureInternal({
        organizationId: "org",
        kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      }),
    ).resolves.toBe(project);
    expect(repository.createInternalOrFindWinner).not.toHaveBeenCalled();
  });

  /** @scenario "A feature ensures an internal project" */
  it("creates the internal project on the oldest team", async () => {
    const repository = new StubRepository();

    await expect(
      createService(repository).ensureInternal({
        organizationId: "org",
        kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      }),
    ).resolves.toEqual(project);
    expect(repository.createInternalOrFindWinner).toHaveBeenCalledWith({
      id: "governance-project",
      name: "Governance (internal)",
      slug: "governance-org",
      apiKey: "secret-api-key",
      teamId: "oldest-team",
      kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      framework: "governance",
    });
  });

  /** @scenario "A feature ensures an internal project" */
  it("creates the checkup project under its own slug and kind", async () => {
    const repository = new StubRepository();

    await createService(repository).ensureInternal({
      organizationId: "org",
      kind: PROJECT_KIND.INTERNAL_CHECKUP,
    });

    expect(repository.findInternalByOrganization).toHaveBeenCalledWith({
      organizationId: "org",
      kind: PROJECT_KIND.INTERNAL_CHECKUP,
    });
    expect(repository.createInternalOrFindWinner).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "checkup-org",
        kind: PROJECT_KIND.INTERNAL_CHECKUP,
        framework: "checkup",
      }),
    );
  });

  describe("given the organization has no internal project of the kind but its slug is held", () => {
    /** @scenario "A feature ensures an internal project" */
    it("reuses the project holding the slug when it is of the same kind", async () => {
      const repository = new StubRepository();
      repository.findInternalBySlug.mockResolvedValue(project);

      await expect(
        createService(repository).ensureInternal({
          organizationId: "org",
          kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
        }),
      ).resolves.toBe(project);
      expect(repository.findInternalBySlug).toHaveBeenCalledWith("governance-org");
      expect(repository.createInternalOrFindWinner).not.toHaveBeenCalled();
    });

    /** @scenario "A feature ensures an internal project" */
    it("hands a slug held by a different kind to the repository's create-or-find-winner", async () => {
      const repository = new StubRepository();
      repository.findInternalBySlug.mockResolvedValue({
        ...project,
        kind: PROJECT_KIND.INTERNAL_CHECKUP,
      });

      await expect(
        createService(repository).ensureInternal({
          organizationId: "org",
          kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
        }),
      ).resolves.toEqual(project);
      expect(repository.createInternalOrFindWinner).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "governance-org",
          kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
        }),
      );
    });
  });

  describe("when a feature reads internal projects", () => {
    /** @scenario "A feature reads an internal project" */
    it("finds the organization's internal project of the kind", async () => {
      const repository = new StubRepository();
      repository.existing = project;

      await expect(
        createService(repository).findInternal({
          organizationId: "org",
          kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
        }),
      ).resolves.toBe(project);
      expect(repository.findInternalByOrganization).toHaveBeenCalledWith({
        organizationId: "org",
        kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      });
    });

    it("answers null when the organization has none", async () => {
      await expect(
        createService(new StubRepository()).findInternal({
          organizationId: "org",
          kind: PROJECT_KIND.INTERNAL_CHECKUP,
        }),
      ).resolves.toBeNull();
    });

    it("lists the live internal project ids of a kind", async () => {
      const repository = new StubRepository();
      repository.findLiveInternalIds.mockResolvedValue(["p1", "p2"]);

      await expect(
        createService(repository).findInternalIds({ kind: PROJECT_KIND.INTERNAL_CHECKUP }),
      ).resolves.toEqual(["p1", "p2"]);
      expect(repository.findLiveInternalIds).toHaveBeenCalledWith({
        kind: PROJECT_KIND.INTERNAL_CHECKUP,
      });
    });
  });

  /** @scenario "A feature ensures an internal project" */
  it("rejects an organization with no team", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    organizations.teamId = null;

    await expect(
      createService(repository, organizations).ensureInternal({
        organizationId: "org",
        kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
      }),
    ).rejects.toBeInstanceOf(OrganizationHasNoTeamError);
  });

  it("delegates the effective presence decision to Project persistence", async () => {
    const repository = new StubRepository();

    await expect(
      createService(repository).isPresenceEnabled({ projectId: "project-1" }),
    ).resolves.toBe(true);
    expect(repository.isPresenceEnabled).toHaveBeenCalledWith("project-1");
  });

  /** @scenario The organization is resolved through the project's team */
  it("returns the project organization through the throwing Project service", async () => {
    const repository = new StubRepository();
    repository.findWithTeam.mockResolvedValue({
      ...applicationProject,
      team: {
        id: "team_1",
        name: "Team",
        slug: "team",
        organizationId: "org",
        createdAt: new Date(0),
        updatedAt: new Date(0),
        archivedAt: null,
        isPersonal: false,
        ownerUserId: null,
        departmentId: null,
      },
    });

    await expect(createService(repository).getOrganizationId("project_1")).resolves.toBe("org");
  });

  /** @scenario An unknown or archived project has no organization */
  it("fails with ProjectNotFoundError when the tenant names no active project", async () => {
    const repository = new StubRepository();
    repository.findWithTeam.mockResolvedValue(null);

    await expect(
      createService(repository).getOrganizationId("project_missing"),
    ).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  /** @scenario "A compatibility caller resolves a project tenant target" */
  it("returns absence for a missing or orphaned compatibility tenant lookup", async () => {
    const repository = new StubRepository();
    repository.findOrganizationId.mockResolvedValue(undefined);

    await expect(createService(repository).findOrganizationId("project_missing")).resolves.toBe(
      undefined,
    );
    expect(repository.findOrganizationId).toHaveBeenCalledWith("project_missing");
  });

  /** @scenario "A project is created in an existing shared team" */
  it("creates an application project through its own repository", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();

    await expect(
      createService(repository, organizations).create({
        organizationId: "org",
        teamId: "team_1",
        name: "Application",
        language: "typescript",
        framework: "langchain",
      }),
    ).resolves.toBe(applicationProject);

    expect(organizations.findActiveTeam).toHaveBeenCalledWith({
      teamId: "team_1",
      organizationId: "org",
    });
    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "governance-project",
        slug: "application-roject",
        teamId: "team_1",
        name: "Application",
      }),
    );
  });

  describe("when a project is created", () => {
    const input = {
      organizationId: "org",
      teamId: "team_1",
      name: "Application",
      language: "typescript",
      framework: "langchain",
    };

    /** @scenario "A new project is recorded on project's own pipeline" */
    it("records it on project_lifecycle with its ids", async () => {
      const send = vi.fn(() => Promise.resolve());
      const created = ProjectCreatedNoticeService.create({
        logger: { error: () => void 0 },
        projects: {
          findWithOrgAdmin: async () => null,
          findWithTeam: async () => null,
        },
      });
      created.connect({
        recordProjectCreated: { send, sendBatch: async () => undefined },
        recordProjectLegacyKeyRevoked: { send: async () => undefined },
        recordPresenceSettingChanged: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectMoved: { send: async () => undefined },
        recordProjectArchived: { send: async () => undefined },
        recordProjectDepartmentAssigned: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectTraceSharingDisabled: { send: async () => undefined },
        recordProjectAggregateRuleChanged: { send: async () => undefined },
        recordProjectRevived: { send: async () => undefined },
      });

      await createService(new StubRepository(), new StubOrganizationService(), created).create(
        input,
      );

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: applicationProject.id,
          projectId: applicationProject.id,
          organizationId: "org",
        }),
      );
    });

    /** @scenario "A new project's created fact carries its team and whether it is personal" */
    it("records the new project's team and personal flag on its created fact", async () => {
      const send = vi.fn(async (_payload: unknown) => undefined);
      const created = ProjectCreatedNoticeService.create({
        logger: { error: () => void 0 },
        projects: {
          findWithOrgAdmin: async () => null,
          findWithTeam: async () => null,
        },
      });
      created.connect({
        recordProjectCreated: { send, sendBatch: async () => undefined },
        recordProjectLegacyKeyRevoked: { send: async () => undefined },
        recordPresenceSettingChanged: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectMoved: { send: async () => undefined },
        recordProjectArchived: { send: async () => undefined },
        recordProjectDepartmentAssigned: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectTraceSharingDisabled: { send: async () => undefined },
        recordProjectAggregateRuleChanged: { send: async () => undefined },
        recordProjectRevived: { send: async () => undefined },
      });

      await createService(new StubRepository(), new StubOrganizationService(), created).create(
        input,
      );

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: applicationProject.id,
          teamId: applicationProject.teamId,
          isPersonal: applicationProject.isPersonal,
        }),
      );
    });

    /** @scenario "A failure to record the new project does not block its creation" */
    it("still creates the project and logs the failure", async () => {
      const error = vi.fn();
      const created = ProjectCreatedNoticeService.create({
        logger: { error },
        projects: {
          findWithOrgAdmin: async () => null,
          findWithTeam: async () => null,
        },
      });
      created.connect({
        recordProjectCreated: {
          send: () => Promise.reject(new Error("queue down")),
          sendBatch: async () => undefined,
        },
        recordProjectLegacyKeyRevoked: { send: async () => undefined },
        recordPresenceSettingChanged: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectMoved: { send: async () => undefined },
        recordProjectArchived: { send: async () => undefined },
        recordProjectDepartmentAssigned: {
          send: async () => undefined,
          sendBatch: async () => undefined,
        },
        recordProjectTraceSharingDisabled: { send: async () => undefined },
        recordProjectAggregateRuleChanged: { send: async () => undefined },
        recordProjectRevived: { send: async () => undefined },
      });

      await expect(
        createService(new StubRepository(), new StubOrganizationService(), created).create(input),
      ).resolves.toBe(applicationProject);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: applicationProject.id }),
        expect.any(String),
      );
    });
  });

  /** @scenario "A project is created with a new team" */
  it("asks Organization to create and grant a new team", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();

    await createService(repository, organizations).create({
      organizationId: "org",
      userId: "user",
      newTeamName: "New Team",
      name: "Application",
      language: "typescript",
      framework: "langchain",
    });

    expect(organizations.createdTeams).toEqual([{ organizationId: "org", name: "New Team" }]);
    // The creator answers for it: Organization makes them the new team's ADMIN.
    expect(organizations.staffedTeams).toEqual([
      {
        input: {
          organizationId: "org",
          name: "New Team",
          members: [{ userId: "user", role: "ADMIN" }],
        },
        by: { id: "user" },
      },
    ]);
    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: "team_new" }));
  });

  it("lists team projects through Project persistence", async () => {
    const repository = new StubRepository();
    await expect(
      createService(repository).listByTeam({
        organizationId: "org",
        teamId: "team_1",
      }),
    ).resolves.toEqual([applicationProject]);
    expect(repository.findAllByTeam).toHaveBeenCalledWith({
      organizationId: "org",
      teamId: "team_1",
    });
  });

  it("loads project names in one deduplicated repository call", async () => {
    const repository = new StubRepository();
    repository.findNamesByIds.mockResolvedValue([
      {
        id: "project_1",
        name: "First",
        slug: "first",
        teamId: "team_1",
        organizationId: "org",
        isPersonal: false,
        ownerUserId: null,
        kind: PROJECT_KIND.APPLICATION,
      },
      {
        id: "project_2",
        name: "Second",
        slug: "second",
        teamId: "team_2",
        organizationId: "org",
        isPersonal: false,
        ownerUserId: null,
        kind: PROJECT_KIND.APPLICATION,
      },
    ]);

    await expect(
      createService(repository).listNamesByIds({
        projectIds: ["project_1", "project_2", "project_1"],
      }),
    ).resolves.toEqual([
      {
        id: "project_1",
        name: "First",
        slug: "first",
        teamId: "team_1",
        organizationId: "org",
        isPersonal: false,
        ownerUserId: null,
        kind: PROJECT_KIND.APPLICATION,
      },
      {
        id: "project_2",
        name: "Second",
        slug: "second",
        teamId: "team_2",
        organizationId: "org",
        isPersonal: false,
        ownerUserId: null,
        kind: PROJECT_KIND.APPLICATION,
      },
    ]);
    expect(repository.findNamesByIds).toHaveBeenCalledWith({
      projectIds: ["project_1", "project_2"],
      liveOnly: false,
    });
  });

  it("lists durable project ids for an organization", async () => {
    const repository = new StubRepository();
    repository.findIdsByOrganization.mockResolvedValue(["project_1", "project_2"]);

    await expect(
      createService(repository).listIdsByOrganization({ organizationId: "org" }),
    ).resolves.toEqual(["project_1", "project_2"]);
    expect(repository.findIdsByOrganization).toHaveBeenCalledWith("org");
  });

  /** @scenario "The model-defaults scope picker offers an archived project" */
  it("passes includeArchived to the live read, defaulting to false", async () => {
    const repository = new StubRepository();
    const service = createService(repository);

    await service.findLiveNonGovernanceIdsByOrganization({ organizationId: "org" });
    await service.findLiveNonGovernanceIdsByOrganization({
      organizationId: "org",
      includeArchived: true,
    });

    expect(repository.findLiveNonGovernanceIds).toHaveBeenNthCalledWith(1, {
      organizationId: "org",
      includeArchived: false,
    });
    expect(repository.findLiveNonGovernanceIds).toHaveBeenNthCalledWith(2, {
      organizationId: "org",
      includeArchived: true,
    });
  });

  it("bounds active project scope queries and reports another page", async () => {
    const repository = new StubRepository();
    repository.findActiveByScopes.mockResolvedValue([
      applicationProject,
      { ...applicationProject, id: "project_2" },
    ]);

    await expect(
      createService(repository).listActiveByScopes({
        organizationId: "org",
        organizationWide: false,
        teamIds: ["team_1"],
        projectIds: [],
        limit: 1,
      }),
    ).resolves.toEqual({ data: [applicationProject], hasMore: true });
    expect(repository.findActiveByScopes).toHaveBeenCalledWith({
      organizationId: "org",
      organizationWide: false,
      teamIds: ["team_1"],
      projectIds: [],
      limit: 1,
    });
  });

  it("does not hit persistence when no project scope can match", async () => {
    const repository = new StubRepository();

    await expect(
      createService(repository).listActiveByScopes({
        organizationId: "org",
        organizationWide: false,
        teamIds: [],
        projectIds: [],
        limit: 10,
      }),
    ).resolves.toEqual({ data: [], hasMore: false });
    expect(repository.findActiveByScopes).not.toHaveBeenCalled();
  });

  /** @scenario "A project is created in an existing shared team" */
  /** @scenario "A personal workspace project is protected" */
  it("does not allow an application project into a personal workspace", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    organizations.findActiveTeam.mockResolvedValue({
      id: "personal-team",
      isPersonal: true,
    });

    await expect(
      createService(repository, organizations).create({
        organizationId: "org",
        teamId: "personal-team",
        name: "Second project",
        language: "typescript",
        framework: "langchain",
      }),
    ).rejects.toThrow("Projects cannot be created in a personal workspace");
    expect(repository.create).not.toHaveBeenCalled();
  });

  /** @scenario ProjectService.update with no teamId leaves team unchanged */
  it("updates without looking up a destination team when teamId is absent", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();

    await createService(repository, organizations).update({
      id: applicationProject.id,
      organizationId: "org",
      by: MEMBER,
      data: { name: "Renamed" },
    });

    expect(organizations.findActiveTeam).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledWith({
      id: applicationProject.id,
      organizationId: "org",
      data: { name: "Renamed" },
    });
  });

  /** @scenario ProjectService.update rejects archived destination team */
  it("rejects an unavailable destination team", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    organizations.findActiveTeam.mockResolvedValue(null);

    await expect(
      createService(repository, organizations).update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { teamId: "missing" },
      }),
    ).rejects.toBeInstanceOf(DestinationTeamNotFoundError);
    expect(repository.update).not.toHaveBeenCalled();
  });

  /** Attempts the move; `outcome` is what the update resolved or rejected with. */
  const attemptBoundaryMove = async ({
    current,
    destination,
  }: {
    current: ProjectWithTeam;
    destination: { id: string; isPersonal: boolean };
  }) => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    repository.findWithTeam.mockResolvedValue(current);
    organizations.findActiveTeam.mockResolvedValue(destination);

    const outcome = await createService(repository, organizations)
      .update({
        id: current.id,
        organizationId: "org",
        by: MEMBER,
        data: { teamId: destination.id },
      })
      .catch((error: unknown) => error);
    return { outcome, repository };
  };

  /** @scenario Editing a project cannot move it out of a personal workspace */
  /** @scenario "A personal workspace project is protected" */
  it("refuses to move a personal project into a shared team", async () => {
    const { outcome, repository } = await attemptBoundaryMove({
      current: projectWithTeam({ isPersonal: true, teamId: "personal" }),
      destination: { id: "shared", isPersonal: false },
    });

    expect(outcome).toBeInstanceOf(PersonalWorkspaceBoundaryError);
    expect(repository.update).not.toHaveBeenCalled();
  });

  /** @scenario Editing a project cannot move it into a personal workspace */
  /** @scenario "A personal workspace project is protected" */
  it("refuses to move a shared project into a personal workspace", async () => {
    const { outcome, repository } = await attemptBoundaryMove({
      current: projectWithTeam({ isPersonal: false, teamId: "shared" }),
      destination: { id: "personal", isPersonal: true },
    });

    expect(outcome).toBeInstanceOf(PersonalWorkspaceBoundaryError);
    expect(repository.update).not.toHaveBeenCalled();
  });

  /** @scenario ProjectService.update changes teamId with same-org validation */
  /** @scenario tRPC project.update accepts optional teamId */
  it("moves the project to a live team in the same organization", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    repository.findWithTeam.mockResolvedValue(projectWithTeam({ teamId: "team_1" }));
    organizations.findActiveTeam.mockResolvedValue({
      id: "team_2",
      isPersonal: false,
    });

    await createService(repository, organizations).update({
      id: applicationProject.id,
      organizationId: "org",
      by: MEMBER,
      data: { teamId: "team_2" },
    });

    expect(organizations.findActiveTeam).toHaveBeenCalledWith({
      teamId: "team_2",
      organizationId: "org",
    });
    expect(repository.update).toHaveBeenCalledWith({
      id: applicationProject.id,
      organizationId: "org",
      data: { teamId: "team_2" },
    });
  });

  describe("when a caller moves a project to another team", () => {
    const attemptMove = async (granted: AuthzPermission[]) => {
      const repository = new StubRepository();
      const organizations = new StubOrganizationService();
      repository.findWithTeam.mockResolvedValue(projectWithTeam({ teamId: "team_1" }));
      organizations.findActiveTeam.mockResolvedValue({ id: "team_2", isPersonal: false });

      const outcome = await createService(repository, organizations, undefined, (permission) =>
        granted.includes(permission),
      )
        .update({
          id: applicationProject.id,
          organizationId: "org",
          by: MEMBER,
          data: { teamId: "team_2" },
        })
        .catch((error: unknown) => error);
      return { outcome, repository };
    };

    /** @scenario "A member who may only update a project cannot move it to another team" */
    it("refuses a caller who may update the project but not manage it", async () => {
      const { outcome, repository } = await attemptMove(["project:update", "project:create"]);

      expect(outcome).toBeInstanceOf(ProjectPermissionDeniedError);
      expect(repository.update).not.toHaveBeenCalled();
    });

    /** @scenario "A member who may only update a project cannot move it to another team" */
    it("refuses a manager who may not create projects in the destination team", async () => {
      const { outcome, repository } = await attemptMove(["project:update", "project:manage"]);

      expect(outcome).toBeInstanceOf(ProjectPermissionDeniedError);
      expect(repository.update).not.toHaveBeenCalled();
    });

    /** @scenario "A project manager who may create in the destination team moves the project" */
    it("moves the project for a manager who may create in the destination team", async () => {
      const { outcome, repository } = await attemptMove(["project:manage", "project:create"]);

      expect(outcome).toBe(applicationProject);
      expect(repository.update).toHaveBeenCalled();
    });
  });

  /** @scenario tRPC project.update rejects cross-org team */
  /** @scenario "Project settings cross an organization boundary" */
  it("refuses a destination team that belongs to another organization", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    organizations.findActiveTeam.mockResolvedValue(null);

    await expect(
      createService(repository, organizations).update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { teamId: "team-of-another-org" },
      }),
    ).rejects.toBeInstanceOf(DestinationTeamNotFoundError);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it("allows an update that names the current personal team", async () => {
    const repository = new StubRepository();
    const organizations = new StubOrganizationService();
    repository.findWithTeam.mockResolvedValue(
      projectWithTeam({ isPersonal: true, teamId: "personal" }),
    );
    organizations.findActiveTeam.mockResolvedValue({
      id: "personal",
      isPersonal: true,
    });

    await expect(
      createService(repository, organizations).update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { name: "My Workspace", teamId: "personal" },
      }),
    ).resolves.toBe(applicationProject);
  });

  /** @scenario Deleting a project cannot empty a personal workspace */
  /** @scenario "A personal workspace project is protected" */
  it("refuses to archive a personal project", async () => {
    const repository = new StubRepository();
    repository.findWithTeam.mockResolvedValue(projectWithTeam({ isPersonal: true }));

    await expect(
      createService(repository).archive({
        id: applicationProject.id,
        organizationId: "org",
      }),
    ).rejects.toBeInstanceOf(PersonalProjectProtectedError);
    expect(repository.archive).not.toHaveBeenCalled();
  });

  describe("given the hidden governance project", () => {
    const governance = () =>
      projectWithTeam({ kind: PROJECT_KIND.INTERNAL_GOVERNANCE, id: "governance-project" });

    /** @scenario The governance area cannot be archived through the projects API */
    it("refuses to archive it, naming it an internal record", async () => {
      const repository = new StubRepository();
      repository.findWithTeam.mockResolvedValue(governance());

      const refusal = await createService(repository)
        .archive({ id: "governance-project", organizationId: "org" })
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(GovernanceProjectProtectedError);
      expect((refusal as Error).message).toBe(GOVERNANCE_PROJECT_ROUTE_REFUSAL);
      expect((refusal as Error).message).toContain("internal governance record, not a workspace");
      expect(repository.archive).not.toHaveBeenCalled();
    });

    /** @scenario The governance area cannot be renamed or moved through the projects API */
    it("refuses to rename it and refuses to move it to another team", async () => {
      const repository = new StubRepository();
      repository.findWithTeam.mockResolvedValue(governance());
      const organizations = new StubOrganizationService();
      organizations.findActiveTeam.mockResolvedValue({ id: "team_2", isPersonal: false });
      const service = createService(repository, organizations);

      await expect(
        service.update({
          id: "governance-project",
          organizationId: "org",
          by: MEMBER,
          data: { name: "x" },
        }),
      ).rejects.toBeInstanceOf(GovernanceProjectProtectedError);
      await expect(
        service.update({
          id: "governance-project",
          organizationId: "org",
          by: MEMBER,
          data: { teamId: "team_2" },
        }),
      ).rejects.toBeInstanceOf(GovernanceProjectProtectedError);
      expect(repository.update).not.toHaveBeenCalled();
    });

    it("leaves another organization's project to the repository, not to the guard", async () => {
      const repository = new StubRepository();
      repository.findWithTeam.mockResolvedValue(
        projectWithTeam({
          kind: PROJECT_KIND.INTERNAL_GOVERNANCE,
          team: { ...projectWithTeam().team, organizationId: "someone-else" },
        }),
      );

      await expect(
        createService(repository).archive({ id: "governance-project", organizationId: "org" }),
      ).resolves.toMatchObject({ id: applicationProject.id });
      expect(repository.archive).toHaveBeenCalledOnce();
    });

    /** @scenario An ordinary project is unaffected by the guard */
    it("renames and archives an ordinary project as before", async () => {
      const repository = new StubRepository();
      repository.findWithTeam.mockResolvedValue(projectWithTeam());
      const service = createService(repository);

      await expect(
        service.update({
          id: applicationProject.id,
          organizationId: "org",
          by: MEMBER,
          data: { name: "x" },
        }),
      ).resolves.toBe(applicationProject);
      await expect(
        service.archive({ id: applicationProject.id, organizationId: "org" }),
      ).resolves.toMatchObject({ id: applicationProject.id });
    });
  });

  it("mints a slug from the name and generated project id", async () => {
    const repository = new StubRepository();

    await createService(repository).create({
      organizationId: "org",
      teamId: "team_1",
      name: "Governance & Insights",
      language: "typescript",
      framework: "langchain",
    });

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "governance-insights-roject" }),
    );
  });

  /** @scenario An active project is stamped when its activity is stale */
  /** @scenario A mapped pull request stamps its own column */
  it("keeps coding-agent activity columns on independent clocks", async () => {
    const repository = new StubRepository();
    const at = fromDate(new Date("2026-08-25T12:00:00.000Z"));
    const service = createService(repository);

    await service.touchCodingAgentSessionSeen({
      projectId: applicationProject.id,
      at,
    });
    await service.touchCodingAgentPullRequestSeen({
      projectId: applicationProject.id,
      at,
    });

    const expected = {
      projectId: applicationProject.id,
      at,
      staleBefore: fromDate(new Date("2026-08-25T11:00:00.000Z")),
    };
    expect(repository.touchCodingAgentSessionSeen).toHaveBeenCalledWith(expected);
    expect(repository.touchCodingAgentPullRequestSeen).toHaveBeenCalledWith(expected);
  });

  describe("when asked isTeamMember", () => {
    describe("given an unknown project", () => {
      it("reports false without asking the organisation roster", async () => {
        const repository = new StubRepository();
        const organizations = new StubOrganizationService();

        await expect(
          createService(repository, organizations).isTeamMember({
            projectId: "missing",
            userId: "user_1",
          }),
        ).resolves.toBe(false);
        expect(organizations.findMemberTeamIds).not.toHaveBeenCalled();
      });
    });

    describe("when the user belongs to another team in the same organisation", () => {
      it("reports false", async () => {
        const repository = new StubRepository();
        repository.findWithTeam.mockResolvedValue(projectWithTeam({ teamId: "team_1" }));
        const organizations = new StubOrganizationService();
        organizations.findMemberTeamIds.mockResolvedValue(["team_other"]);

        await expect(
          createService(repository, organizations).isTeamMember({
            projectId: applicationProject.id,
            userId: "user_1",
          }),
        ).resolves.toBe(false);
      });
    });

    describe("when the user belongs to the project's team", () => {
      it("reports true and asks the roster for that organisation and user", async () => {
        const repository = new StubRepository();
        repository.findWithTeam.mockResolvedValue(projectWithTeam({ teamId: "team_1" }));
        const organizations = new StubOrganizationService();
        organizations.findMemberTeamIds.mockResolvedValue(["team_other", "team_1"]);

        await expect(
          createService(repository, organizations).isTeamMember({
            projectId: applicationProject.id,
            userId: "user_1",
          }),
        ).resolves.toBe(true);
        expect(organizations.findMemberTeamIds).toHaveBeenCalledWith({
          organizationId: "org",
          userId: "user_1",
        });
      });
    });
  });
});

describe("ProjectService lifecycle facts for authz's lineage", () => {
  function recording({ failing = false }: { failing?: boolean } = {}) {
    const moved = vi.fn(async (_payload: unknown) =>
      failing ? Promise.reject(new Error("queue down")) : undefined,
    );
    const archived = vi.fn(async (_payload: unknown) =>
      failing ? Promise.reject(new Error("queue down")) : undefined,
    );
    const error = vi.fn();
    const created = ProjectCreatedNoticeService.create({
      logger: { error },
      projects: {
        findWithOrgAdmin: async () => null,
        findWithTeam: async () => null,
      },
    });
    created.connect({
      recordProjectCreated: { send: async () => undefined, sendBatch: async () => undefined },
      recordProjectLegacyKeyRevoked: { send: async () => undefined },
      recordPresenceSettingChanged: {
        send: async () => undefined,
        sendBatch: async () => undefined,
      },
      recordProjectMoved: { send: moved },
      recordProjectArchived: { send: archived },
      recordProjectDepartmentAssigned: {
        send: async () => undefined,
        sendBatch: async () => undefined,
      },
      recordProjectTraceSharingDisabled: { send: async () => undefined },
      recordProjectAggregateRuleChanged: { send: async () => undefined },
      recordProjectRevived: { send: async () => undefined },
    });
    const repository = new StubRepository();
    repository.findWithTeam.mockResolvedValue(projectWithTeam({ teamId: "team_alpha" }));
    const organizations = new StubOrganizationService();
    organizations.findActiveTeam.mockImplementation(async ({ teamId }) => ({
      id: teamId,
      isPersonal: false,
    }));

    return {
      service: createService(repository, organizations, created),
      repository,
      moved,
      archived,
      error,
    };
  }

  describe("when a project is moved to another team", () => {
    /** @scenario "A project moved to another team is recorded as project's fact" */
    it("records a moved fact naming both teams and the organization", async () => {
      const { service, moved } = recording();

      await service.update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { teamId: "team_beta" },
      });

      expect(moved).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: applicationProject.id,
          projectId: applicationProject.id,
          organizationId: "org",
          fromTeamId: "team_alpha",
          toTeamId: "team_beta",
        }),
      );
    });
  });

  describe("when a project's settings are saved without a team change", () => {
    /** @scenario "Saving a project without changing its team records no moved fact" */
    it("records no moved fact for the same team or no team", async () => {
      const { service, moved } = recording();

      await service.update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { teamId: "team_alpha" },
      });
      await service.update({
        id: applicationProject.id,
        organizationId: "org",
        by: MEMBER,
        data: { name: "Renamed" },
      });

      expect(moved).not.toHaveBeenCalled();
    });
  });

  describe("when a project is archived", () => {
    /** @scenario "An archived project is recorded as project's fact" */
    it("records an archived fact with the organization", async () => {
      const { service, archived } = recording();

      await service.archive({ id: applicationProject.id, organizationId: "org" });

      expect(archived).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: applicationProject.id,
          projectId: applicationProject.id,
          organizationId: "org",
        }),
      );
    });
  });

  describe("when the lifecycle record fails", () => {
    /** @scenario "A move or archive whose fact cannot be recorded still stands" */
    it("saves the move and the archive and logs each failure", async () => {
      const { service, repository, error } = recording({ failing: true });

      await expect(
        service.update({
          id: applicationProject.id,
          organizationId: "org",
          by: MEMBER,
          data: { teamId: "team_beta" },
        }),
      ).resolves.toBe(applicationProject);
      await expect(
        service.archive({ id: applicationProject.id, organizationId: "org" }),
      ).resolves.toMatchObject({ id: applicationProject.id });

      expect(repository.update).toHaveBeenCalled();
      expect(repository.archive).toHaveBeenCalled();
      expect(error).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: applicationProject.id }),
        expect.any(String),
      );
    });
  });
});

describe("ProjectService department facts for data privacy's fold", () => {
  function recording({ assigned }: { assigned: boolean }) {
    const departments = vi.fn(async (_payload: unknown) => undefined);
    const created = ProjectCreatedNoticeService.create({
      logger: { error: vi.fn() },
      projects: {
        findWithOrgAdmin: async () => null,
        findWithTeam: async () => projectWithTeam({ teamId: "team_alpha", departmentId: "risk" }),
      },
    });
    created.connect({
      recordProjectCreated: { send: async () => undefined, sendBatch: async () => undefined },
      recordProjectLegacyKeyRevoked: { send: async () => undefined },
      recordPresenceSettingChanged: {
        send: async () => undefined,
        sendBatch: async () => undefined,
      },
      recordProjectMoved: { send: async () => undefined },
      recordProjectArchived: { send: async () => undefined },
      recordProjectDepartmentAssigned: { send: departments, sendBatch: async () => undefined },
      recordProjectTraceSharingDisabled: { send: async () => undefined },
      recordProjectAggregateRuleChanged: { send: async () => undefined },
      recordProjectRevived: { send: async () => undefined },
    });
    const repository = new StubRepository();
    repository.assignProjectDepartment.mockResolvedValue(assigned);

    return {
      service: createService(repository, new StubOrganizationService(), created),
      departments,
    };
  }

  const assignment = {
    organizationId: "org",
    projectId: applicationProject.id,
    departmentId: "risk",
  };

  /** @scenario "A project's department assignment is recorded as project's fact" */
  it("records the department with the project's team and personal flag", async () => {
    const { service, departments } = recording({ assigned: true });

    await expect(service.assignProjectDepartment(assignment)).resolves.toBe(true);

    expect(departments).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: applicationProject.id,
        projectId: applicationProject.id,
        organizationId: "org",
        departmentId: "risk",
        teamId: "team_alpha",
        isPersonal: false,
      }),
    );
    expect(departments.mock.calls[0]?.[0]).not.toHaveProperty("backfilled");
  });

  /** @scenario "Assigning a department to a project outside the organization records no fact" */
  it("records nothing when no project in the organization was assigned", async () => {
    const { service, departments } = recording({ assigned: false });

    await expect(service.assignProjectDepartment(assignment)).resolves.toBe(false);

    expect(departments).not.toHaveBeenCalled();
  });
});

describe("ProjectService legacy key lookup", () => {
  describe("when a caller presents a revoked legacy key", () => {
    /** @scenario "Revoking the legacy key stops nothing the platform runs" */
    it("resolves no project and never asks the store", async () => {
      const repository = new StubRepository();
      repository.findIdByLegacyApiKey.mockResolvedValue("project_alpha");
      const service = createService(repository);

      await expect(
        service.findIdByLegacyApiKey({ token: "lw-revoked-project_alpha" }),
      ).resolves.toBeNull();
      expect(repository.findIdByLegacyApiKey).not.toHaveBeenCalled();
    });
  });
});
