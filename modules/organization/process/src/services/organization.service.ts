import type { AuthzApi } from "@langwatch/authz-contract";
import type { GuidedOnboardingRecord } from "@langwatch/onboarding-contract";
import {
  UserNotInOrganizationError,
  getOldestTeamInputSchema,
  getOrganizationBillingProfileInputSchema,
  getOrganizationIdByTeamIdInputSchema,
  getOrganizationMembersInputSchema,
  type AddOrganizationTeamMemberInput,
  type CreateOrganizationTeamInput,
  type CreateOrganizationTeamWithMembersInput,
  type EnsuredPersonalWorkspace,
  type FindPersonalWorkspaceInput,
  type GetOrganizationTeamInput,
  type GetOrganizationTeamByIdInput,
  type GetOrganizationTeamBySlugForMemberInput,
  type GetOrganizationTeamWithMembersInput,
  type GetOldestTeamInput,
  type GetOrganizationBillingProfileInput,
  type GetOrganizationIdByTeamIdInput,
  type GetOrganizationMembersInput,
  type ListOrganizationTeamsInput,
  type ListOrganizationTeamsWithMembersInput,
  type ListOrganizationTeamAccessInput,
  type OrganizationBillingProfile,
  type OrganizationWithAdministrators,
  type OrganizationTeam,
  type OrganizationTeamAccess,
  type OrganizationTeamPage,
  type OrganizationTeamWithMembers,
  type OrganizationSettings,
  type PersonalFeatures,
  type PersonalWorkspace,
  type PersonalWorkspaceFeaturesInput,
  type PersonalWorkspaceInput,
  type RemoveOrganizationTeamMemberInput,
  type UpdateOrganizationTeamInput,
  type UpdateOrganizationTeamWithMembersInput,
  type UpdateOrganizationSettingsInput,
  type UpdateOrganizationSettingsResult,
  type OrganizationIdPage,
  type OrganizationIdPageInput,
  type OrganizationUsageCount,
  OrganizationNotFoundForTeamError,
  type PricingModel,
  type OrganizationCurrency,
} from "@langwatch/organization-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type { GroupIdentity } from "../features/group/services/group-identity.service.ts";
import { OrganizationGroupService } from "../features/group/services/organization-group.service.ts";
import type { PersonalWorkspaceDiagnostics } from "../features/personal-workspace/services/personal-workspace-diagnostics.service.ts";
import type { PersonalWorkspaceIdentity } from "../features/personal-workspace/services/personal-workspace-identity.service.ts";
import {
  PersonalWorkspaceService,
  type PersonalWorkspaceNotices,
} from "../features/personal-workspace/services/personal-workspace.service.ts";
import type { GroupRepository } from "../repositories/group.repository.ts";
import type {
  OrganizationRepository,
  OrganizationTeamProject,
} from "../repositories/organization.repository.ts";
import type { TeamRepository } from "../repositories/team.repository.ts";
import { OrganizationLicensingFactsService } from "./organization-licensing-facts.service.ts";
import {
  OrganizationSettingsService,
  type OrganizationSettingsNotices,
} from "./organization-settings.service.ts";
import { OrganizationTeamAccessService } from "./organization-team-access.service.ts";
import { OrganizationTeamMembersService } from "./organization-team-members.service.ts";
import { OrganizationTeamService } from "./organization-team.service.ts";
import type { TeamIdentity } from "./team-identity.service.ts";

export type { OrganizationSettingsNotices };

/** What the organization service is built from. */
type OrganizationServiceDependencies = {
  repository: OrganizationRepository;
  teams: TeamRepository;
  groups: GroupRepository;
  identities: PersonalWorkspaceIdentity;
  teamIdentities: TeamIdentity;
  groupIdentities: GroupIdentity;
  authz: AuthzApi;
  grants: AuthzApi;
  diagnostics?: PersonalWorkspaceDiagnostics;
  /** Where a newly created personal workspace is recorded, so project records its project. */
  notices?: PersonalWorkspaceNotices;
  /** Where a changed presence switch is recorded, so presence folds it. */
  settingsNotices?: OrganizationSettingsNotices;
};

export class OrganizationService {
  private readonly repository: OrganizationRepository;
  private readonly teams: TeamRepository;

  private constructor(options: OrganizationServiceDependencies) {
    this.repository = options.repository;
    this.teams = options.teams;
    this.groupService = OrganizationGroupService.create(options);
    this.teamAccess = OrganizationTeamAccessService.create(options);
    this.teamMembers = OrganizationTeamMembersService.create({
      ...options,
      createTeam: (input) => this.createTeam(input),
      assertTeamNameFree: (input) => this.teamService.assertNameFree(input),
    });
    this.teamService = OrganizationTeamService.create(options);
    this.settingsService = OrganizationSettingsService.create(options);
    this.licensingFacts = OrganizationLicensingFactsService.create(options);
    this.personalWorkspaces = PersonalWorkspaceService.create({
      ...options,
      diagnostics: options.diagnostics,
      notices: options.notices,
    });
  }

  private readonly groupService: OrganizationGroupService;

  private readonly teamAccess: OrganizationTeamAccessService;

  private readonly teamMembers: OrganizationTeamMembersService;

  private readonly personalWorkspaces: PersonalWorkspaceService;

  /** Read directly by the app where a team read needs no organization-level wrapping. */
  readonly teamService: OrganizationTeamService;

  private readonly settingsService: OrganizationSettingsService;

  private readonly licensingFacts: OrganizationLicensingFactsService;

  async isMember(input: {
    organizationId: string;
    userId: string;
    includeDeactivated?: boolean;
  }): Promise<boolean> {
    try {
      await this.teams.getOrganizationMembers({
        organizationId: input.organizationId,
        userIds: [input.userId],
        activeOnly: input.includeDeactivated !== true,
      });

      return true;
    } catch (error) {
      if (error instanceof UserNotInOrganizationError) {
        return false;
      }

      throw error;
    }
  }

  /**
   * Which of the named organizations this person belongs to, resolved in one
   * read rather than one per organization.
   */
  listAllIds(input?: OrganizationIdPageInput): Promise<OrganizationIdPage> {
    return this.repository.listAllIds(input);
  }

  /** Every project id under the organization's teams, archived included. */
  listProjectIds(organizationId: string): Promise<string[]> {
    return this.repository.findProjectIds(organizationId);
  }

  findProjectNames(projectIds: readonly string[]): Promise<{ id: string; name: string }[]> {
    return this.repository.findProjectNames(projectIds);
  }

  listProjects(input: {
    organizationId: string;
    hiddenKinds: readonly string[];
    teamId?: string;
    limit?: number;
  }): Promise<OrganizationTeamProject[]> {
    return this.repository.findProjects(input);
  }

  countUsage(input: { organizationIds: readonly string[] }): Promise<OrganizationUsageCount> {
    return this.repository.countUsage(input);
  }

  memberOrganizationIds(input: { userId: string; organizationIds: string[] }): Promise<string[]> {
    return this.teams.memberOrganizationIds(input);
  }

  /** Every organization this person belongs to, for a caller with no list of
   *  candidates to filter. */
  organizationIdsForMember(input: { userId: string; activeOnly?: boolean }): Promise<string[]> {
    return this.teams.organizationIdsForMember(input);
  }

  getOrganizationMembers(input: GetOrganizationMembersInput): Promise<string[]> {
    return this.teams.getOrganizationMembers(getOrganizationMembersInputSchema.parse(input));
  }

  async getOrganizationIdByTeamId(input: GetOrganizationIdByTeamIdInput): Promise<string> {
    const parsed = getOrganizationIdByTeamIdInputSchema.parse(input);
    const organizationId = await this.teams.findOrganizationId(parsed);
    if (organizationId === null) throw new OrganizationNotFoundForTeamError(parsed.teamId);
    return organizationId;
  }

  async getSettings(input: { organizationId: string }): Promise<OrganizationSettings> {
    return this.settingsService.getSettings(input);
  }

  getPricing(input: {
    organizationId: string;
  }): Promise<{ pricingModel: PricingModel | null; currency: "USD" | "EUR" }> {
    return this.repository.getPricing(input);
  }

  getDatasetLimits(input: {
    organizationId: string;
  }): Promise<{ attachmentMaxBytes: number | null }> {
    return this.repository.getDatasetLimits(input);
  }

  isInstantEvalsOptedIn(input: { organizationId: string }): Promise<boolean> {
    return this.repository.isInstantEvalsOptedIn(input);
  }

  /** The moment that counts is the one the agreement was given, so it is taken here. */
  recordInstantEvalsOptIn(input: { organizationId: string; userId: string }): Promise<void> {
    return this.repository.recordInstantEvalsOptIn({ ...input, at: nowInstant() });
  }

  isPiiRedactionModelAccepted(input: { organizationId: string }): Promise<boolean> {
    return this.repository.isPiiRedactionModelAccepted(input);
  }

  recordPiiRedactionModelAcceptance(input: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    return this.repository.recordPiiRedactionModelAcceptance({ ...input, at: nowInstant() });
  }

  /** The guided-onboarding record, where the organization keeps it. */
  readGuidedOnboardingState(input: { organizationId: string }): Promise<GuidedOnboardingRecord> {
    return this.repository.getGuidedOnboarding(input);
  }

  writeGuidedOnboardingState(input: {
    organizationId: string;
    record: GuidedOnboardingRecord;
  }): Promise<GuidedOnboardingRecord> {
    return this.repository.saveGuidedOnboarding(input);
  }

  async updateSettings(
    input: UpdateOrganizationSettingsInput,
    by: Readonly<{ id: string }> | null,
  ): Promise<UpdateOrganizationSettingsResult> {
    return this.settingsService.updateSettings(input, by);
  }
  /** The presence step's record of one page of stored presence switches; keyed once per row. */
  async recordStoredPresenceSettingPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<{ lastOrganizationId: string | null; organizations: number }> {
    return this.settingsService.recordStoredPresenceSettingPage(input);
  }

  static create(options: OrganizationServiceDependencies): OrganizationService {
    return new OrganizationService(options);
  }

  getOldestTeamId(input: GetOldestTeamInput): Promise<string> {
    const parsed = getOldestTeamInputSchema.parse(input);

    return this.repository.getOldestTeamId(parsed.organizationId);
  }

  getWithAdministrators(input: {
    organizationId: string;
  }): Promise<OrganizationWithAdministrators> {
    return this.repository.getWithAdministrators(input.organizationId);
  }

  updateSentPlanLimitAlert(input: { organizationId: string; sentAt: Instant }): Promise<void> {
    return this.repository.updateSentPlanLimitAlert(input);
  }

  /** Billing's checkout currency, applied from its fact (R42). */
  updateCurrency(input: { organizationId: string; currency: OrganizationCurrency }): Promise<void> {
    return this.repository.updateCurrency(input);
  }

  /** Billing's pricing model, applied from its fact (R42). */
  updatePricingModel(input: { organizationId: string; pricingModel: PricingModel }): Promise<void> {
    return this.repository.updatePricingModel(input);
  }

  /** Licensing's switch, from its fact: the switched-off list gains or loses one name. */
  switchConnectService(
    input: Parameters<OrganizationLicensingFactsService["switchConnectService"]>[0],
  ): Promise<void> {
    return this.licensingFacts.switchConnectService(input);
  }

  /** How licensing's last sync ended, from its fact. */
  updateConnectSyncOutcome(input: {
    organizationId: string;
    at: Instant;
    error: string | null;
  }): Promise<void> {
    return this.repository.updateConnectSyncOutcome(input);
  }

  /** Writes licensing's key only while its row still holds the one the fact names (C3-KEY-HASH). */
  setLicense(input: Parameters<OrganizationLicensingFactsService["setLicense"]>[0]): Promise<void> {
    return this.licensingFacts.setLicense(input);
  }

  clearLicense(input: { organizationId: string }): Promise<void> {
    return this.repository.clearLicense(input);
  }

  /** As `/me` read it: the configured contact, else the longest-seated enabled administrator. */
  async findSupportContact(input: { organizationId: string }): Promise<string | null> {
    return this.settingsService.findSupportContact(input);
  }

  getBillingProfile(
    input: GetOrganizationBillingProfileInput,
  ): Promise<OrganizationBillingProfile> {
    return this.repository.getBillingProfile(
      getOrganizationBillingProfileInputSchema.parse(input).organizationId,
    );
  }

  ensurePersonalWorkspace(input: PersonalWorkspaceInput): Promise<EnsuredPersonalWorkspace> {
    return this.personalWorkspaces.ensurePersonalWorkspace(input);
  }

  getPersonalWorkspace(input: FindPersonalWorkspaceInput): Promise<PersonalWorkspace> {
    return this.personalWorkspaces.getPersonalWorkspace(input);
  }

  getPersonalWorkspaceFeatures(input: PersonalWorkspaceFeaturesInput): Promise<PersonalFeatures> {
    return this.personalWorkspaces.getPersonalWorkspaceFeatures(input);
  }

  enableAllPersonalWorkspaceFeatures(
    input: PersonalWorkspaceFeaturesInput,
  ): Promise<PersonalFeatures> {
    return this.personalWorkspaces.enableAllPersonalWorkspaceFeatures(input);
  }

  disableAllPersonalWorkspaceFeatures(
    input: PersonalWorkspaceFeaturesInput,
  ): Promise<PersonalFeatures> {
    return this.personalWorkspaces.disableAllPersonalWorkspaceFeatures(input);
  }

  getTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.teamService.getTeam(input);
  }

  findPersonalTeamOwners(
    input: Readonly<{ organizationId: string; teamIds: readonly string[] }>,
  ): Promise<{ teamId: string; ownerUserId: string | null }[]> {
    return this.teamService.findPersonalTeamOwners(input);
  }

  listTeams(input: ListOrganizationTeamsInput): Promise<OrganizationTeamPage> {
    return this.teamService.listTeams(input);
  }

  async createTeam(input: CreateOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.teamService.createTeam(input);
  }

  updateTeam(input: UpdateOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.teamService.updateTeam(input);
  }

  async archiveTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.teamService.archiveTeam(input);
  }

  addTeamMember(input: AddOrganizationTeamMemberInput): Promise<void> {
    return this.teamMembers.addTeamMember(input);
  }

  removeTeamMember(input: RemoveOrganizationTeamMemberInput): Promise<void> {
    return this.teamMembers.removeTeamMember(input);
  }

  getTeamById(input: GetOrganizationTeamByIdInput): Promise<OrganizationTeam> {
    return this.teamService.getTeamById(input);
  }

  async getTeamBySlugForMember(
    input: GetOrganizationTeamBySlugForMemberInput,
  ): Promise<OrganizationTeam> {
    return this.teamService.getTeamBySlugForMember(input);
  }

  getTeamWithMembers(
    input: GetOrganizationTeamWithMembersInput,
  ): Promise<OrganizationTeamWithMembers> {
    return this.teamMembers.getTeamWithMembers(input);
  }

  listTeamsWithMembers(
    input: ListOrganizationTeamsWithMembersInput,
  ): Promise<OrganizationTeamWithMembers[]> {
    return this.teamMembers.listTeamsWithMembers(input);
  }

  createTeamWithMembers(input: CreateOrganizationTeamWithMembersInput): Promise<OrganizationTeam> {
    return this.teamMembers.createTeamWithMembers(input);
  }

  updateTeamWithMembers(input: UpdateOrganizationTeamWithMembersInput): Promise<void> {
    return this.teamMembers.updateTeamWithMembers(input);
  }

  listTeamAccess(input: ListOrganizationTeamAccessInput): Promise<OrganizationTeamAccess[]> {
    return this.teamAccess.listTeamAccess(input);
  }

  async getGroup(
    input: Parameters<OrganizationGroupService["getGroup"]>[0],
  ): ReturnType<OrganizationGroupService["getGroup"]> {
    return this.groupService.getGroup(input);
  }

  async listGroups(
    input: Parameters<OrganizationGroupService["listGroups"]>[0],
  ): ReturnType<OrganizationGroupService["listGroups"]> {
    return this.groupService.listGroups(input);
  }

  async listGroupsForMember(
    input: Parameters<OrganizationGroupService["listGroupsForMember"]>[0],
  ): ReturnType<OrganizationGroupService["listGroupsForMember"]> {
    return this.groupService.listGroupsForMember(input);
  }

  async listGroupIdsForMember(
    input: Parameters<OrganizationGroupService["listGroupIdsForMember"]>[0],
  ): ReturnType<OrganizationGroupService["listGroupIdsForMember"]> {
    return this.groupService.listGroupIdsForMember(input);
  }

  async createGroup(
    input: Parameters<OrganizationGroupService["createGroup"]>[0],
  ): ReturnType<OrganizationGroupService["createGroup"]> {
    return this.groupService.createGroup(input);
  }

  async renameGroup(
    input: Parameters<OrganizationGroupService["renameGroup"]>[0],
  ): ReturnType<OrganizationGroupService["renameGroup"]> {
    return this.groupService.renameGroup(input);
  }

  async deleteGroup(
    input: Parameters<OrganizationGroupService["deleteGroup"]>[0],
  ): ReturnType<OrganizationGroupService["deleteGroup"]> {
    return this.groupService.deleteGroup(input);
  }

  async addGroupMember(
    input: Parameters<OrganizationGroupService["addGroupMember"]>[0],
  ): ReturnType<OrganizationGroupService["addGroupMember"]> {
    return this.groupService.addGroupMember(input);
  }

  async removeGroupMember(
    input: Parameters<OrganizationGroupService["removeGroupMember"]>[0],
  ): ReturnType<OrganizationGroupService["removeGroupMember"]> {
    return this.groupService.removeGroupMember(input);
  }

  async listGroupBindings(
    input: Parameters<OrganizationGroupService["listGroupBindings"]>[0],
  ): ReturnType<OrganizationGroupService["listGroupBindings"]> {
    return this.groupService.listGroupBindings(input);
  }

  async addGroupGrant(
    input: Parameters<OrganizationGroupService["addGroupGrant"]>[0],
  ): ReturnType<OrganizationGroupService["addGroupGrant"]> {
    return this.groupService.addGroupGrant(input);
  }

  async removeGroupGrant(
    input: Parameters<OrganizationGroupService["removeGroupGrant"]>[0],
  ): ReturnType<OrganizationGroupService["removeGroupGrant"]> {
    return this.groupService.removeGroupGrant(input);
  }

  async applyGroupEdits(
    input: Parameters<OrganizationGroupService["applyGroupEdits"]>[0],
  ): ReturnType<OrganizationGroupService["applyGroupEdits"]> {
    return this.groupService.applyGroupEdits(input);
  }
}
