import {
  AuthzGrantsService,
  type AuthzApi,
  AuthzLedgerUnavailableError,
  type AuthzAttachBindingsInput,
  type AuthzAttachBindingsOutput,
  type AuthzAccessBinding,
  type AuthzRevokeBindingsInput,
  type AuthzRevokeBindingsWhereInput,
} from "@langwatch/authz-contract";
import type { GuidedOnboardingRecord } from "@langwatch/onboarding-contract";
import {
  OrganizationHasNoTeamError,
  OrganizationNotFoundError,
  PersonalTeamProtectedError,
  TeamMembershipNotFoundError,
  TeamNotFoundError,
  UserNotInOrganizationError,
  type DocsPlaygroundPolicy,
  type OrganizationBillingProfile,
  type OrganizationIdPage,
  type OrganizationTeam,
  type OrganizationTeamPage,
  type PersonalFeatures,
  type PersonalWorkspace,
  type PricingModel,
  type PiiPriceAcceptances,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { GroupIdentity } from "../../features/group/services/group-identity.service.ts";
import type { PersonalWorkspaceIdentity } from "../../features/personal-workspace/services/personal-workspace-identity.service.ts";
import type * as groupRepositoryModule from "../../repositories/group.repository.ts";
import {
  OrganizationRepository,
  type EnsuredPersonalTeam,
  type OrganizationActiveMemberPage,
  type PersonalWorkspaceFeatureProject,
  type PersonalWorkspaceResourceIds,
  type StoredOrganizationSettings,
} from "../../repositories/organization.repository.ts";
import { TeamRepository } from "../../repositories/team.repository.ts";
import { OrganizationService } from "../organization.service.ts";
import type { TeamIdentity } from "../team-identity.service.ts";

class StubRepository extends OrganizationRepository {
  async recordPrivateDataplaneSeen(): Promise<void> {}

  async findBySsoDomain(): Promise<null> {
    return null;
  }

  async listAllIds(): Promise<OrganizationIdPage> {
    return { ids: [], next: null };
  }

  async findPresenceSettingPage(): Promise<[]> {
    return [];
  }

  async findActiveMemberPage(): Promise<OrganizationActiveMemberPage> {
    return { lastOrganizationId: null, organizations: 0, members: [] };
  }

  async findOperatorRows(): Promise<[]> {
    return [];
  }

  async countUsage(): Promise<{ members: number; teams: number; ssoProviders: string[] }> {
    return { members: 0, teams: 0, ssoProviders: [] };
  }

  guidedOnboarding: GuidedOnboardingRecord = { state: { paths: [], donePaths: [] }, variant: null };
  storedSettings: StoredOrganizationSettings | null = null;

  async getJoinSetting(): Promise<{
    domainJoin: "request";
    joinDomains: string[];
    joinerRole: "MEMBER";
  }> {
    return { domainJoin: "request", joinDomains: [], joinerRole: "MEMBER" };
  }

  async saveJoinSetting(): Promise<void> {}

  async getSessionPolicy(): Promise<{ maxSessionDurationDays: number }> {
    return { maxSessionDurationDays: 0 };
  }

  async saveSessionPolicy(): Promise<void> {}

  async getDocsPlaygroundPolicy(): Promise<DocsPlaygroundPolicy> {
    return { docsPlaygroundSessionsEnabled: true, docsPlaygroundSessionsDisabledAt: null };
  }

  async saveDocsPlaygroundPolicy(): Promise<void> {}

  async getSignInSecurityPolicy(): Promise<never> {
    throw new Error("not used");
  }

  async updateSignInSecurityPolicy(): Promise<void> {}

  async findSignInSecurityPoliciesForUser(): Promise<[]> {
    return [];
  }

  async findConfiguredSignInSecurityPolicies(): Promise<[]> {
    return [];
  }

  async getPricing(): Promise<{ pricingModel: PricingModel | null; currency: "USD" | "EUR" }> {
    return { pricingModel: null, currency: "EUR" };
  }

  async getDatasetLimits(): Promise<{ attachmentMaxBytes: number | null }> {
    return { attachmentMaxBytes: null };
  }

  async isInstantEvalsOptedIn(): Promise<boolean> {
    return false;
  }

  async recordInstantEvalsOptIn(): Promise<void> {}

  async clearInstantEvalsOptIn(): Promise<void> {}

  async isPiiRedactionModelAccepted(): Promise<boolean> {
    return false;
  }

  async recordPiiRedactionModelAcceptance(): Promise<void> {}

  async getPiiPriceAcceptances(): Promise<PiiPriceAcceptances> {
    return { organizationAcceptedAt: null, checksAcceptedAt: null, checksSetByStaff: false };
  }

  async recordPiiChecksPriceAcceptance(): Promise<void> {}

  async recordPiiChecksStaffCharge(): Promise<void> {}

  async withdrawPiiChecksStaffCharge(): Promise<void> {}

  async getGuidedOnboarding(): Promise<GuidedOnboardingRecord> {
    return this.guidedOnboarding;
  }

  async saveGuidedOnboarding({
    record,
  }: {
    organizationId: string;
    record: GuidedOnboardingRecord;
  }): Promise<GuidedOnboardingRecord> {
    this.guidedOnboarding = record;

    return record;
  }

  settingsUpdate: Record<string, unknown> | null = null;
  constructor(
    private readonly teamId: string | null,
    private billingProfile: OrganizationBillingProfile | null = {
      id: "org",
      name: "Acme",
      billingCustomerId: null,
    },
  ) {
    super();
  }

  async getOldestTeamId(organizationId: string): Promise<string> {
    if (!this.teamId) throw new OrganizationHasNoTeamError(organizationId);
    return this.teamId;
  }

  findStoredSettings(): Promise<StoredOrganizationSettings | null> {
    return Promise.resolve(this.storedSettings);
  }

  hasS3Secret = false;

  async hasStoredS3Secret(): Promise<boolean> {
    return this.hasS3Secret;
  }

  updateSettings(input: Record<string, unknown>): Promise<void> {
    this.settingsUpdate = input;
    return Promise.resolve();
  }

  async getBillingProfile(): Promise<OrganizationBillingProfile> {
    if (!this.billingProfile) throw new OrganizationNotFoundError();
    return this.billingProfile;
  }

  async getWithAdministrators(): Promise<never> {
    throw new OrganizationNotFoundError();
  }

  async updateSentPlanLimitAlert(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async updateCurrency(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async updatePricingModel(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async findConnectServicesDisabled(): Promise<string[]> {
    return [];
  }

  async updateConnectServicesDisabled(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async updateConnectSyncOutcome(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async setLicense(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async clearLicense(): Promise<void> {
    throw new OrganizationNotFoundError();
  }

  async findLicensingLicenseKeys(): Promise<string[]> {
    return [];
  }

  async findFirstAdministratorEmail(): Promise<string | null> {
    return null;
  }

  getPersonalWorkspace(): Promise<PersonalWorkspace> {
    return Promise.reject(new TeamNotFoundError());
  }

  ensurePersonalWorkspace(): Promise<EnsuredPersonalTeam> {
    throw new Error("not used by this test");
  }

  getPersonalWorkspaceFeatureProject(): Promise<PersonalWorkspaceFeatureProject> {
    throw new Error("not used by this test");
  }

  findProjectIds(): ReturnType<OrganizationRepository["findProjectIds"]> {
    throw new Error("not used by this test");
  }

  findProjectNames(): ReturnType<OrganizationRepository["findProjectNames"]> {
    throw new Error("not used by this test");
  }

  findProjects(): ReturnType<OrganizationRepository["findProjects"]> {
    throw new Error("not used by this test");
  }

  findLiveProjectOrganizationIds(): ReturnType<
    OrganizationRepository["findLiveProjectOrganizationIds"]
  > {
    throw new Error("not used by this test");
  }

  appendPersonalWorkspaceFeaturesAudit(_input: {
    projectId: string;
    callerUserId: string;
    organizationId: string | null;
    action: string;
    before: PersonalFeatures;
    after: PersonalFeatures;
  }): Promise<void> {
    return Promise.resolve();
  }
}

class FixedIdentities implements PersonalWorkspaceIdentity {
  create(): PersonalWorkspaceResourceIds {
    return {
      teamId: "team",
      teamSlug: "team",
      projectSlug: "project",
      ownerBindingId: "binding",
    };
  }

  newProjectId(): string {
    return "project";
  }
}

class UnusedTeams extends TeamRepository {
  get(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  findOrganizationId(): Promise<string | null> {
    throw new Error("not used by this test");
  }
  findPersonalTeamOwners(): Promise<{ teamId: string; ownerUserId: string | null }[]> {
    throw new Error("not used by this test");
  }
  listPage(): Promise<OrganizationTeamPage> {
    throw new Error("not used by this test");
  }
  create(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  update(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  archive(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  getOrganizationMembers = (): Promise<string[]> => {
    throw new Error("not used by this test");
  };
  memberOrganizationIds(): Promise<string[]> {
    throw new Error("not used by this test");
  }

  organizationIdsForMember(): Promise<string[]> {
    throw new Error("not used by this test");
  }
  getById(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  getBySlug(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
  findActive(): Promise<OrganizationTeam[]> {
    throw new Error("not used by this test");
  }
  countActive(): Promise<{ shared: number; personal: number }> {
    throw new Error("not used by this test");
  }
  fenceMembershipChange(): Promise<OrganizationTeam> {
    throw new Error("not used by this test");
  }
}

class FixedTeamIdentities implements TeamIdentity {
  createTeam(): { teamId: string; slug: string } {
    return { teamId: "team", slug: "team" };
  }
  createBindingId(): string {
    return "binding";
  }
}

class RecordingGrants extends AuthzGrantsService {
  readonly attachedInputs: AuthzAttachBindingsInput[] = [];
  readonly revokedInputs: AuthzRevokeBindingsWhereInput[] = [];
  readonly revokedBindingInputs: AuthzRevokeBindingsInput[] = [];
  removed = 1;
  readonly revoke = unsupported<AuthzGrantsService["revoke"]>();
  readonly offboard = unsupported<AuthzGrantsService["offboard"]>();
  readonly attachResourceGrant = unsupported<AuthzGrantsService["attachResourceGrant"]>();
  readonly revokeResourceGrants = unsupported<AuthzGrantsService["revokeResourceGrants"]>();
  readonly changeBindingRole = unsupported<AuthzGrantsService["changeBindingRole"]>();
  readonly offboardMember = unsupported<AuthzGrantsService["offboardMember"]>();
  readonly defineRole = unsupported<AuthzGrantsService["defineRole"]>();
  readonly deleteRole = unsupported<AuthzGrantsService["deleteRole"]>();
  readonly createBinding = unsupported<AuthzGrantsService["createBinding"]>();
  readonly updateBinding = unsupported<AuthzGrantsService["updateBinding"]>();
  readonly deleteBinding = unsupported<AuthzGrantsService["deleteBinding"]>();
  readonly applyMemberBindings = unsupported<AuthzGrantsService["applyMemberBindings"]>();
  readonly listGrants = unsupported<AuthzGrantsService["listGrants"]>();
  readonly getGrant = unsupported<AuthzGrantsService["getGrant"]>();
  readonly createGrant = unsupported<AuthzGrantsService["createGrant"]>();
  readonly changeGrantRole = unsupported<AuthzGrantsService["changeGrantRole"]>();
  readonly revokeGrant = unsupported<AuthzGrantsService["revokeGrant"]>();
  readonly invalidateOrganization = unsupported<AuthzGrantsService["invalidateOrganization"]>();
  readonly findLiveSharedProjectGrants =
    unsupported<AuthzGrantsService["findLiveSharedProjectGrants"]>();
  readonly attachSharedProjectGrant = unsupported<AuthzGrantsService["attachSharedProjectGrant"]>();
  readonly awaitSharedProjectGrants = unsupported<AuthzGrantsService["awaitSharedProjectGrants"]>();
  readonly revokeSharedProjectGrants =
    unsupported<AuthzGrantsService["revokeSharedProjectGrants"]>();

  constructor(private readonly failure?: Error) {
    super();
  }

  attachBindings(input: AuthzAttachBindingsInput): Promise<AuthzAttachBindingsOutput> {
    if (this.failure) return Promise.reject(this.failure);
    this.attachedInputs.push(input);
    return Promise.resolve({
      attached: input.bindings.map(({ bindingId }) => bindingId),
      duplicates: [],
    });
  }

  revokeBindingsWhere(input: AuthzRevokeBindingsWhereInput): Promise<number> {
    this.revokedInputs.push(input);
    return Promise.resolve(this.removed);
  }

  revokeBindings(input: AuthzRevokeBindingsInput): Promise<void> {
    this.revokedBindingInputs.push(input);
    return Promise.resolve();
  }

  /** Unreached here: this fake's ledger holds no writer for a grant. */
  retireDirectoryGrants(): Promise<number> {
    return Promise.resolve(0);
  }

  findDirectoryCausedChanges(): Promise<[]> {
    return Promise.resolve([]);
  }
}

function unsupported<Method>(): Method {
  return (() => Promise.reject(new Error("not used by this test"))) as Method;
}

function createService(
  repository: OrganizationRepository,
  grants: AuthzGrantsService = new RecordingGrants(),
  teams: TeamRepository = new UnusedTeams(),
  teamBindings: AuthzAccessBinding[] = [
    {
      id: "binding_member",
      organizationId: "org",
      userId: "user",
      groupId: null,
      apiKeyId: null,
      role: "MEMBER",
      customRoleId: null,
      scopeType: "TEAM",
      scopeId: "team",
      createdAt: new Date(1),
      user: null,
      group: null,
      apiKey: null,
      customRole: null,
    },
    {
      id: "binding_admin",
      organizationId: "org",
      userId: "admin",
      groupId: null,
      apiKeyId: null,
      role: "ADMIN",
      customRoleId: null,
      scopeType: "TEAM",
      scopeId: "team",
      createdAt: new Date(1),
      user: null,
      group: null,
      apiKey: null,
      customRole: null,
    },
  ],
): OrganizationService {
  const authzApi = createApiFixture<AuthzApi>({
    listScopeBindings: async () => teamBindings,
    attachBindings: (input) => grants.attachBindings(input),
    revokeBindings: (input) => grants.revokeBindings(input),
    revokeBindingsWhere: (input) => grants.revokeBindingsWhere(input),
  });
  return OrganizationService.create({
    repository,
    teams,
    groups: createApiFixture<groupRepositoryModule.GroupRepository>({
      findMembersForGroups: () => Promise.resolve(new Map()),
    }),
    identities: new FixedIdentities(),
    teamIdentities: new FixedTeamIdentities(),
    groupIdentities: {} as GroupIdentity,
    authz: authzApi,
    grants: authzApi,
  });
}

const sharedTeam: OrganizationTeam = {
  id: "team",
  name: "Shared",
  slug: "shared-team",
  organizationId: "org",
  isPersonal: false,
  ownerUserId: null,
  archivedAt: null,
  createdAt: new Date(1),
  updatedAt: new Date(1),
};

class MemoryTeams extends TeamRepository {
  team: OrganizationTeam = sharedTeam;
  member = true;
  activeMember = true;
  organizationMemberReads = 0;

  memberOrganizationIds(): Promise<string[]> {
    throw new Error("not used by this test");
  }

  organizationIdsForMember(): Promise<string[]> {
    throw new Error("not used by this test");
  }

  get(): Promise<OrganizationTeam> {
    return Promise.resolve(this.team);
  }
  findOrganizationId({ teamId }: { teamId: string }): Promise<string | null> {
    return Promise.resolve(teamId === this.team.id ? this.team.organizationId : null);
  }
  findPersonalTeamOwners(): Promise<{ teamId: string; ownerUserId: string | null }[]> {
    throw new Error("not used by this test");
  }
  listPage(): Promise<OrganizationTeamPage> {
    return Promise.resolve({
      data: [this.team],
      pagination: { page: 1, limit: 50, total: 1 },
    });
  }
  create(input: {
    teamId: string;
    name: string;
    slug: string;
    organizationId: string;
  }): Promise<OrganizationTeam> {
    this.team = {
      ...sharedTeam,
      id: input.teamId,
      name: input.name,
      slug: input.slug,
      organizationId: input.organizationId,
    };
    return Promise.resolve(this.team);
  }
  update(input: { name?: string }): Promise<OrganizationTeam> {
    this.team = { ...this.team, name: input.name ?? this.team.name };
    return Promise.resolve(this.team);
  }
  archive(): Promise<OrganizationTeam> {
    this.team = { ...this.team, archivedAt: new Date(2) };
    return Promise.resolve(this.team);
  }
  getOrganizationMembers = (input: {
    userIds: string[];
    activeOnly?: boolean;
  }): Promise<string[]> => {
    this.organizationMemberReads += 1;
    if ((!this.member || (input.activeOnly && !this.activeMember)) && input.userIds[0]) {
      return Promise.reject(new UserNotInOrganizationError(input.userIds[0]));
    }
    return Promise.resolve(input.userIds);
  };
  getById(): Promise<OrganizationTeam> {
    return Promise.resolve(this.team);
  }
  getBySlug(input: { slug: string }): Promise<OrganizationTeam> {
    return input.slug === this.team.slug
      ? Promise.resolve(this.team)
      : Promise.reject(new TeamNotFoundError(input.slug));
  }
  findActive(): Promise<OrganizationTeam[]> {
    return Promise.resolve([this.team]);
  }
  countActive(): Promise<{ shared: number; personal: number }> {
    throw new Error("not used by this test");
  }
  async fenceMembershipChange(input: {
    name?: string;
    change: () => Promise<void>;
  }): Promise<OrganizationTeam> {
    await input.change();
    this.team = { ...this.team, name: input.name ?? this.team.name };
    return this.team;
  }
}

describe("OrganizationService", () => {
  it("answers the organization behind a team", async () => {
    const service = createService(
      new StubRepository("team"),
      new RecordingGrants(),
      new MemoryTeams(),
    );

    await expect(service.getOrganizationIdByTeamId({ teamId: "team" })).resolves.toBe("org");
  });

  it("refuses a team nothing owns with organization_not_found_for_team", async () => {
    const service = createService(
      new StubRepository("team"),
      new RecordingGrants(),
      new MemoryTeams(),
    );

    await expect(service.getOrganizationIdByTeamId({ teamId: "gone" })).rejects.toMatchObject({
      code: "organization_not_found_for_team",
    });
  });

  it("returns management settings through the canonical service", async () => {
    const repository = new StubRepository("team");
    repository.storedSettings = {
      id: "org",
      name: "Acme",
      slug: "acme",
      supportContact: null,
      presenceEnabled: true,
      traceSharingEnabled: true,
      primaryIntent: null,
      s3Endpoint: "https://storage.example.com",
      s3AccessKeyId: "key",
      s3Bucket: "bucket",
      directorySeat: "FULL",
      createdAt: new Date(1),
      updatedAt: new Date(2),
    };

    // The repository opens the stored settings, so the answer is the row it returns.
    await expect(createService(repository).getSettings({ organizationId: "org" })).resolves.toEqual(
      repository.storedSettings,
    );
  });

  it("returns committed trace-share revocations after disabling sharing", async () => {
    const repository = new StubRepository("team");
    repository.storedSettings = {
      id: "org",
      name: "Acme",
      slug: "acme",
      supportContact: null,
      presenceEnabled: true,
      traceSharingEnabled: true,
      primaryIntent: null,
      s3Endpoint: null,
      s3AccessKeyId: null,
      s3Bucket: null,
      directorySeat: "FULL",
      createdAt: new Date(1),
      updatedAt: new Date(2),
    };
    await expect(
      createService(repository).updateSettings(
        { organizationId: "org", traceSharingEnabled: false },
        { id: "admin" },
      ),
    ).resolves.toEqual({ traceShareRevocationRequired: true });
    expect(repository.settingsUpdate).toEqual({
      organizationId: "org",
      traceSharingEnabled: false,
    });
  });

  describe("when the settings carry an endpoint and a key id but no secret", () => {
    const storage = {
      organizationId: "org",
      s3Endpoint: "https://s3.example",
      s3AccessKeyId: "AKIA",
    };

    /** @scenario A first-time storage setup with a blank secret is refused */
    it("refuses it when no secret is stored yet", async () => {
      const repository = new StubRepository("team");

      await expect(
        createService(repository).updateSettings(storage, { id: "admin" }),
      ).rejects.toMatchObject({
        code: "validation_error",
        httpStatus: 400,
      });
      expect(repository.settingsUpdate).toBeNull();
    });

    /** @scenario A blank storage secret leaves the stored secret unchanged */
    it("keeps the stored secret when one is held", async () => {
      const repository = new StubRepository("team");
      repository.hasS3Secret = true;

      await createService(repository).updateSettings(storage, { id: "admin" });

      expect(repository.settingsUpdate).not.toHaveProperty("s3SecretAccessKey");
    });
  });

  it("does not request trace-share revocation for settings updates without a sharing transition", async () => {
    const repository = new StubRepository("team");

    await expect(
      createService(repository).updateSettings(
        { organizationId: "org", name: "Renamed" },
        { id: "admin" },
      ),
    ).resolves.toEqual({ traceShareRevocationRequired: false });
    expect(repository.settingsUpdate).toEqual({ organizationId: "org", name: "Renamed" });
  });
  it("reads requested organization members with one repository call", async () => {
    const teams = new MemoryTeams();
    const members = await createService(
      new StubRepository("team"),
      new RecordingGrants(),
      teams,
    ).getOrganizationMembers({ organizationId: "org", userIds: ["user-1", "user-2"] });

    expect(members).toEqual(["user-1", "user-2"]);
    expect(teams.organizationMemberReads).toBe(1);
  });

  /** @scenario "A disabled member is checked for active access" */
  it("distinguishes active membership from a disabled membership", async () => {
    const teams = new MemoryTeams();
    teams.activeMember = false;
    const service = createService(new StubRepository("team"), new RecordingGrants(), teams);

    await expect(service.isMember({ organizationId: "org", userId: "user-1" })).resolves.toBe(
      false,
    );
    await expect(
      service.isMember({ organizationId: "org", userId: "user-1", includeDeactivated: true }),
    ).resolves.toBe(true);
  });

  /** @scenario "A caller requires the oldest team" */
  it("returns the required oldest team", async () => {
    await expect(
      createService(new StubRepository("oldest-team")).getOldestTeamId({
        organizationId: "org",
      }),
    ).resolves.toBe("oldest-team");
  });

  /** @scenario "An organization has no team" */
  it("propagates the organization-owned missing-team error", async () => {
    await expect(
      createService(new StubRepository(null)).getOldestTeamId({
        organizationId: "org",
      }),
    ).rejects.toBeInstanceOf(OrganizationHasNoTeamError);
  });

  it("returns the billing profile", async () => {
    const service = createService(new StubRepository("team"));
    await expect(service.getBillingProfile({ organizationId: "org" })).resolves.toMatchObject({
      billingCustomerId: null,
    });
  });

  it("owns team creation behind the canonical service", async () => {
    const teams = new MemoryTeams();
    await expect(
      createService(new StubRepository("team"), new RecordingGrants(), teams).createTeam({
        organizationId: "org",
        name: "Platform",
      }),
    ).resolves.toMatchObject({ id: "team", slug: "team" });
  });

  /** @scenario "A request mutates a personal team" */
  it("protects personal teams from archive and membership mutation", async () => {
    const teams = new MemoryTeams();
    teams.team = { ...sharedTeam, isPersonal: true, ownerUserId: "owner" };
    const service = createService(new StubRepository("team"), new RecordingGrants(), teams);
    await expect(
      service.archiveTeam({ organizationId: "org", teamId: "team" }),
    ).rejects.toBeInstanceOf(PersonalTeamProtectedError);
    await expect(
      service.addTeamMember({
        organizationId: "org",
        teamId: "team",
        userId: "user",
        role: "MEMBER",
        caller: { type: "user", id: "actor" },
        actor: { type: "user", id: "actor" },
      }),
    ).rejects.toBeInstanceOf(PersonalTeamProtectedError);
  });

  /** @scenario "A request changes team membership" */
  it("uses AuthZ grants for team membership writes", async () => {
    const teams = new MemoryTeams();
    const grants = new RecordingGrants();
    const service = createService(new StubRepository("team"), grants, teams);
    await service.addTeamMember({
      organizationId: "org",
      teamId: "team",
      userId: "user",
      role: "MEMBER",
      caller: { type: "user", id: "actor" },
      actor: { type: "user", id: "actor" },
    });
    // The door forwards its caller: authz bounds the write by what that caller holds.
    expect(grants.attachedInputs[0]).toMatchObject({
      organizationId: "org",
      bindings: [{ principal: { userId: "user" }, scopeId: "team" }],
      caller: { type: "user", id: "actor" },
    });
    await service.removeTeamMember({
      organizationId: "org",
      teamId: "team",
      userId: "user",
      actor: { type: "user", id: "actor" },
    });
    expect(grants.revokedBindingInputs[0]).toMatchObject({
      organizationId: "org",
      bindingIds: ["binding_member"],
    });
  });

  it("rejects membership changes for users outside the organization", async () => {
    const teams = new MemoryTeams();
    teams.member = false;
    await expect(
      createService(new StubRepository("team"), new RecordingGrants(), teams).addTeamMember({
        organizationId: "org",
        teamId: "team",
        userId: "stranger",
        role: "VIEWER",
        caller: { type: "user", id: "actor" },
        actor: { type: "user", id: "actor" },
      }),
    ).rejects.toBeInstanceOf(UserNotInOrganizationError);
  });

  it("reports a missing team membership from the grants service", async () => {
    await expect(
      createService(
        new StubRepository("team"),
        new RecordingGrants(),
        new MemoryTeams(),
        [],
      ).removeTeamMember({
        organizationId: "org",
        teamId: "team",
        userId: "user",
        actor: { type: "user", id: "actor" },
      }),
    ).rejects.toBeInstanceOf(TeamMembershipNotFoundError);
  });

  it("uses the canonical AuthZ grants service for workspace ownership", async () => {
    const repository = new StubRepository("team");
    repository.ensurePersonalWorkspace = () =>
      Promise.resolve({
        kind: "ready",
        workspace: {
          team: {
            id: "team",
            name: "Personal",
            slug: "personal",
            createdAtMs: 1,
          },
          project: {
            id: "project",
            name: "Personal",
            slug: "personal",
            apiKey: "key",
            createdAtMs: 1,
          },
        },
      });
    const grants = new RecordingGrants();

    await expect(
      createService(repository, grants).ensurePersonalWorkspace({
        userId: "user",
        organizationId: "org",
      }),
    ).resolves.toMatchObject({ kind: "ready" });
    expect(grants.attachedInputs).toEqual([
      {
        organizationId: "org",
        bindings: [
          {
            bindingId: "binding",
            principal: { userId: "user" },
            role: "ADMIN",
            customRoleId: null,
            scopeType: "TEAM",
            scopeId: "team",
          },
        ],
        caller: { type: "system" },
        actor: { type: "system", id: "system:personal-workspace" },
        source: "grants-service",
        onDuplicate: "skip",
        awaitProjection: false,
      },
    ]);
  });

  it("only tolerates the portable AuthZ unavailable error", async () => {
    const repository = new StubRepository("team");
    repository.ensurePersonalWorkspace = () =>
      Promise.resolve({
        kind: "ready",
        workspace: {
          team: {
            id: "team",
            name: "Personal",
            slug: "personal",
            createdAtMs: 1,
          },
          project: {
            id: "project",
            name: "Personal",
            slug: "personal",
            apiKey: "key",
            createdAtMs: 1,
          },
        },
      });

    await expect(
      createService(
        repository,
        new RecordingGrants(new AuthzLedgerUnavailableError()),
      ).ensurePersonalWorkspace({
        userId: "user",
        organizationId: "org",
      }),
    ).resolves.toMatchObject({ kind: "ready" });
  });
});
