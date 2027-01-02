import { BindingMissingError, GrantScopeTier } from "@langwatch/authz-contract";
import { NotFoundError } from "@langwatch/handled-error";
import { readJoinerRole } from "@langwatch/identity-contract";
import {
  CannotDemoteLastAdminError,
  CannotDisableLastAdminError,
  CannotRemoveLastAdminError,
  CustomRoleNotAssignableError,
  MemberNotFoundError,
  OrganizationNotFoundError,
  OrganizationSlugTakenError,
  OrganizationUserRole,
  TeamNotFoundError,
  type FullyLoadedOrganization,
  type OrganizationFounding,
  type OrganizationIntent,
  type OrganizationWithMembersAndTheirTeams,
  type TeamUserRole,
  type User,
  type OrganizationAdmission,
  auditImpersonationMetadataSchema,
  ORGANIZATION_KIND,
  PricingModel,
  readDirectorySeat,
  type DirectorySeat,
  type SignUpMembership,
} from "@langwatch/organization-contract";
import { nowInstant, Temporal, type Instant } from "@langwatch/time";

import type { DeveloperAdmissionVia } from "../../rules/admission-audit.rules.ts";
import { auditOriginOf } from "../../rules/audit-origin.rules.ts";
import {
  auditLookProjectIds,
  auditLookProjects,
  extractAuditRightReceiverId,
  pickAuditTargetName,
} from "../../rules/audit-personal-project.rules.ts";
import { extractAuditStaffAccess } from "../../rules/audit-staff-access.rules.ts";
import { isCustomRole } from "../../rules/custom-role-naming.rules.ts";
import {
  isActiveAdmin,
  isAdminDemotion,
  isAssignableCustomRole,
  isLastAdmin,
} from "../../rules/organization-membership.rules.ts";
import type {
  AuditLogFilters,
  CreateAndAssignInput,
  CreateAndAssignResult,
  FounderOrganizationCreated,
  CreateForProvisioningInput,
  DeleteMemberInput,
  EnrichedAuditLog,
  MemberSeatStanding,
  MemberTeamBinding,
  OrganizationMemberSummary,
  OrganizationMemberWithUser,
  OrganizationMembershipRepository,
  OrganizationProvisioningSummary,
  AdmitWaitingMemberInput,
  SetMemberDisabledInput,
  UpdateMemberRoleInput,
  UpdateMemberRoleResult,
  UpdateTeamMemberRoleInput,
  UnfinishedSeatAdmission,
  WaitingMember,
  FoundersPage,
} from "../organization-membership.repository.ts";
import { RoleVersionMovedError } from "../organization-membership.repository.ts";
import type { SeatHold, SeatTransition } from "../seat-hold.repository.ts";
import { MemoryOrganizationSeatRepository } from "./memory.organization-seat.repository.ts";
import {
  organizationOfRow,
  type MemoryAuditLogRow,
  type MemoryOrganizationDatabase,
  type MemoryOrganizationRow,
  type MemoryTeamRow,
  type MemoryUserRow,
} from "./memory.organization.database.ts";

function toUser(row: MemoryUserRow): User {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified === true,
    image: null,
    pendingSsoSetup: false,
    userHashKey: null,
    twoFactorEnabled: false,
    createdAt: Temporal.Instant.fromEpochMilliseconds(0),
    updatedAt: Temporal.Instant.fromEpochMilliseconds(0),
    lastLoginAt: null,
    deactivatedAt: row.deactivatedAt,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
    passkeyNudgeDismissedAt: null,
  };
}

/**
 * In-memory `OrganizationMembershipRepository`, for tests and a memory-backed
 * boot. The admin-lockout guards the Postgres repository locks a row for are
 * answered here with a plain read — no concurrent writer to race against.
 */
function matchesAuditFilters(row: MemoryAuditLogRow, filters: AuditLogFilters): boolean {
  return (
    row.organizationId === filters.organizationId &&
    (!filters.userId || row.userId === filters.userId) &&
    (!filters.projectId ||
      row.projectId === filters.projectId ||
      auditLookProjectIds(row).includes(filters.projectId)) &&
    (!filters.action || row.action.includes(filters.action)) &&
    (!filters.targetKind || row.targetKind === filters.targetKind) &&
    (!filters.targetId || row.targetId === filters.targetId) &&
    isWithinDates(row.createdAt.epochMilliseconds, filters) &&
    (!filters.lookedInto || recordsLookInto(row.metadata, filters.lookedInto))
  );
}

function isWithinDates(
  atMs: number,
  { startDate, endDate }: Pick<AuditLogFilters, "startDate" | "endDate">,
): boolean {
  if (startDate !== undefined && atMs < startDate) return false;
  return endDate === undefined || atMs <= endDate;
}

function recordsLookInto(
  metadata: unknown,
  { projectId, ownerUserId }: NonNullable<AuditLogFilters["lookedInto"]>,
): boolean {
  const { projectIds, ownerUserIds } = (metadata ?? {}) as Record<string, unknown>;
  const lists = (list: unknown, id: string) => Array.isArray(list) && list.includes(id);
  return lists(projectIds, projectId) || lists(ownerUserIds, ownerUserId);
}

export class MemoryOrganizationMembershipRepository implements OrganizationMembershipRepository {
  private constructor(private readonly memory: MemoryOrganizationDatabase) {}

  static create(options: {
    memory: MemoryOrganizationDatabase;
  }): MemoryOrganizationMembershipRepository {
    return new MemoryOrganizationMembershipRepository(options.memory);
  }

  async findUserOrgRoleByTeamId(params: {
    userId: string;
    teamId: string;
  }): Promise<OrganizationUserRole | null> {
    const team = this.memory.teams.get(params.teamId);
    if (!team) return null;
    const row = this.membershipRow({ userId: params.userId, organizationId: team.organizationId });
    return row && !row.disabledAt ? row.role : null;
  }

  async getOrganizationIntent(
    organizationId: string,
  ): Promise<{ primaryIntent: OrganizationIntent | null }> {
    const organization = this.memory.organizations.get(organizationId);
    if (!organization) throw new OrganizationNotFoundError(organizationId);
    return { primaryIntent: organization.primaryIntent ?? null };
  }

  async createAndAssign(input: CreateAndAssignInput): Promise<FounderOrganizationCreated> {
    if (this.findOrganizationBySlug(input.orgSlug)) {
      throw new OrganizationSlugTakenError(input.orgSlug);
    }
    const now = nowInstant();
    this.memory.organizations.set(input.orgId, {
      id: input.orgId,
      name: input.orgName,
      slug: input.orgSlug,
      supportContact: null,
      presenceEnabled: false,
      traceSharingEnabled: false,
      primaryIntent: input.primaryIntent ?? null,
      s3Endpoint: null,
      s3AccessKeyId: null,
      s3SecretAccessKey: null,
      s3Bucket: null,
      stripeCustomerId: null,
      signupData: input.signUpData ?? null,
      pricingModel: input.pricingModel,
      foundedByUserId: input.userId,
      createdAt: now,
      updatedAt: now,
    });
    this.memory.organizationUsers.push({
      userId: input.userId,
      organizationId: input.orgId,
      role: OrganizationUserRole.ADMIN,
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const team = this.createTeamRow({
      teamId: input.teamId,
      name: input.orgName,
      slug: input.teamSlug,
      organizationId: input.orgId,
    });
    this.memory.teamUsers.push({
      teamId: team.id,
      userId: input.userId,
      role: "ADMIN" as TeamUserRole,
      customRoleId: null,
      createdAt: now,
      updatedAt: now,
    });

    return {
      organization: { id: input.orgId, name: input.orgName },
      team: { id: team.id, slug: team.slug, name: team.name },
      grantsConfirmed: true,
    };
  }

  async createForProvisioning(input: CreateForProvisioningInput): Promise<CreateAndAssignResult> {
    if (this.findOrganizationBySlug(input.orgSlug)) {
      throw new OrganizationSlugTakenError(input.orgSlug);
    }
    const now = nowInstant();
    this.memory.organizations.set(input.orgId, {
      id: input.orgId,
      name: input.orgName,
      slug: input.orgSlug,
      supportContact: null,
      presenceEnabled: false,
      traceSharingEnabled: false,
      primaryIntent: null,
      s3Endpoint: null,
      s3AccessKeyId: null,
      s3SecretAccessKey: null,
      s3Bucket: null,
      stripeCustomerId: null,
      pricingModel: input.pricingModel,
      createdAt: now,
      updatedAt: now,
    });
    const team = this.createTeamRow({
      teamId: input.teamId,
      name: input.orgName,
      slug: input.teamSlug,
      organizationId: input.orgId,
    });

    return {
      organization: { id: input.orgId, name: input.orgName },
      team: { id: team.id, slug: team.slug, name: team.name },
    };
  }

  async createSystemOrFind(
    input: Omit<CreateForProvisioningInput, "pricingModel">,
  ): Promise<{ id: string }> {
    const existing = [...this.memory.organizations.values()].find(
      (row) => row.kind === ORGANIZATION_KIND.SYSTEM,
    );
    if (existing) return { id: existing.id };
    await this.createForProvisioning({ ...input, pricingModel: PricingModel.SEAT_EVENT });
    const created = this.memory.organizations.get(input.orgId);
    if (created)
      this.memory.organizations.set(input.orgId, { ...created, kind: ORGANIZATION_KIND.SYSTEM });
    return { id: input.orgId };
  }

  async findAllProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]> {
    return [...this.memory.organizations.values()]
      .filter((organization) => organization.kind !== ORGANIZATION_KIND.SYSTEM)
      .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds)
      .map((organization) => ({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        createdAt: organization.createdAt,
      }));
  }

  async getProvisioningSummaryById(
    organizationId: string,
  ): Promise<OrganizationProvisioningSummary> {
    const organization = this.memory.organizations.get(organizationId);
    if (!organization) throw new OrganizationNotFoundError(organizationId);
    return {
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      createdAt: organization.createdAt,
    };
  }

  async markSelfHostedCustomer(organizationId: string): Promise<void> {
    if (!this.memory.organizations.has(organizationId)) {
      throw new Error(`No organization "${organizationId}" to mark as a self-hosted customer`);
    }
    this.memory.selfHostedCustomers.add(organizationId);
  }

  async findSelfHostedCustomers(): Promise<{ organizationId: string; organizationName: string }[]> {
    return [...this.memory.selfHostedCustomers].flatMap((organizationId) => {
      const organization = this.memory.organizations.get(organizationId);
      return organization ? [{ organizationId, organizationName: organization.name }] : [];
    });
  }

  /** The founder is the earliest membership, as in Postgres: the schema records no creator. */
  async findFoundedBetween({
    fromMs,
    toMs,
    followUntilMs,
  }: {
    fromMs: number;
    toMs: number;
    followUntilMs: number;
  }): Promise<OrganizationFounding[]> {
    const at = (row: { createdAt: Instant }) => row.createdAt.epochMilliseconds;
    const byJoin = this.memory.organizationUsers.toSorted((left, right) => at(left) - at(right));
    return [...this.memory.organizations.values()].flatMap((organization) => {
      if (at(organization) < fromMs || at(organization) > toMs) return [];
      const founder = byJoin.find((row) => row.organizationId === organization.id);
      if (!founder) return [];
      return [
        {
          organizationId: organization.id,
          founderUserId: founder.userId,
          foundedAtMs: at(organization),
          founderMemberships: byJoin
            .filter(
              (row) =>
                row.userId === founder.userId && at(row) >= fromMs && at(row) <= followUntilMs,
            )
            .map((row) => ({ organizationId: row.organizationId, joinedAtMs: at(row) })),
        },
      ];
    });
  }

  /** Oldest organization first, as Postgres orders them. */
  async findSignUpMemberships(userId: string): Promise<SignUpMembership[]> {
    return this.memory.organizationUsers
      .filter((row) => row.userId === userId && !row.disabledAt)
      .flatMap((row) => {
        const organization = this.memory.organizations.get(row.organizationId);
        return organization ? [{ organization, role: row.role }] : [];
      })
      .toSorted(
        (left, right) =>
          left.organization.createdAt.epochMilliseconds -
          right.organization.createdAt.epochMilliseconds,
      )
      .map(({ organization, role }) => ({
        organizationId: organization.id,
        organizationName: organization.name,
        role,
        signUpData: organization.signupData ?? null,
        primaryIntent: organization.primaryIntent,
      }));
  }

  async findRepresentatives(
    organizationId: string,
  ): Promise<{ userId: string; organizationName: string }[]> {
    const organization = this.memory.organizations.get(organizationId);
    const [oldest] = this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId)
      .toSorted(
        (left, right) => left.createdAt.epochMilliseconds - right.createdAt.epochMilliseconds,
      );
    if (!organization || !oldest) return [];
    return [{ userId: oldest.userId, organizationName: organization.name }];
  }

  async deleteProvisionedOrganization(organizationId: string): Promise<void> {
    for (const team of this.teamsOf(organizationId)) this.memory.teams.delete(team.id);
    this.memory.organizationUsers.splice(
      0,
      this.memory.organizationUsers.length,
      ...this.memory.organizationUsers.filter((row) => row.organizationId !== organizationId),
    );
    this.memory.organizations.delete(organizationId);
  }

  async findAllForUser(params: {
    userId: string;
    isDemo: boolean;
    demoProjectUserId: string;
    demoProjectId: string;
  }): Promise<FullyLoadedOrganization[]> {
    const memberOrgIds = new Set(
      this.memory.organizationUsers
        .filter((row) => row.userId === params.userId && row.disabledAt === null)
        .map((row) => row.organizationId),
    );
    if (params.isDemo) {
      const demoProject = this.memory.projects.get(params.demoProjectId);
      const demoTeam = demoProject ? this.memory.teams.get(demoProject.teamId) : undefined;
      if (demoTeam && demoTeam.archivedAt === null) memberOrgIds.add(demoTeam.organizationId);
    }

    return [...this.memory.organizations.values()]
      .filter((organization) => memberOrgIds.has(organization.id))
      .map((organization) => this.fullyLoadedOrganization(organization, params.userId));
  }

  async findOrganizationWithMembers(params: {
    organizationId: string;
    userId: string;
    includeDeactivated: boolean;
  }): Promise<OrganizationWithMembersAndTheirTeams | null> {
    const caller = this.membershipRow({
      userId: params.userId,
      organizationId: params.organizationId,
    });
    if (!caller || caller.disabledAt) return null;
    const organization = this.memory.organizations.get(params.organizationId);
    if (!organization) return null;

    const members = this.memory.organizationUsers
      .filter((row) => row.organizationId === params.organizationId)
      .filter((row) => {
        if (params.includeDeactivated) return true;
        const user = this.memory.users.get(row.userId);
        return !user || user.deactivatedAt === null;
      })
      .map((row) => this.memberWithUser(row));

    return { ...organizationOfRow(organization), members };
  }

  async findMemberById(params: {
    organizationId: string;
    userId: string;
    currentUserId: string;
  }): Promise<OrganizationMemberWithUser | null> {
    const caller = this.membershipRow({
      userId: params.currentUserId,
      organizationId: params.organizationId,
    });
    if (!caller || caller.disabledAt) return null;
    const row = this.membershipRow({
      userId: params.userId,
      organizationId: params.organizationId,
    });
    if (!row) return null;
    return this.memberWithUser(row);
  }

  async findMemberUserIds({ organizationId }: { organizationId: string }): Promise<string[]> {
    return this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId)
      .map((row) => row.userId);
  }

  async findFounderUserId({ organizationId }: { organizationId: string }): Promise<string | null> {
    await this.recordMissingFounders({ organizationIds: [organizationId] });
    return this.memory.organizations.get(organizationId)?.foundedByUserId ?? null;
  }

  async recordMissingFounders({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<number> {
    let recorded = 0;
    for (const organizationId of organizationIds) {
      const organization = this.memory.organizations.get(organizationId);
      if (!organization || organization.foundedByUserId) continue;
      const [first] = this.memory.organizationUsers
        .filter((row) => row.organizationId === organizationId)
        .toSorted(
          (a, b) =>
            a.createdAt.epochMilliseconds - b.createdAt.epochMilliseconds ||
            (a.userId < b.userId ? -1 : 1),
        );
      if (!first) continue;
      this.memory.organizations.set(organizationId, {
        ...organization,
        foundedByUserId: first.userId,
      });
      recorded++;
    }
    return recorded;
  }

  async recordFoundersPage({
    afterOrganizationId,
    limit,
    dryRun,
  }: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<FoundersPage> {
    const page = [...this.memory.organizations.values()]
      .filter((row) => afterOrganizationId === null || row.id > afterOrganizationId)
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit);
    const missing = page
      .filter(
        (row) =>
          !row.foundedByUserId &&
          this.memory.organizationUsers.some((member) => member.organizationId === row.id),
      )
      .map((row) => row.id);
    return {
      lastOrganizationId: page.at(-1)?.id ?? null,
      organizations: page.length,
      recorded: dryRun
        ? missing.length
        : await this.recordMissingFounders({ organizationIds: missing }),
    };
  }

  /** The memory tier keeps no invitation table, so nobody here arrived on one. */
  async findInvitedMemberIds(_params: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<string[]> {
    return [];
  }

  async findActiveMemberUsers(organizationId: string): Promise<User[]> {
    return this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId && row.disabledAt === null)
      .map((row) => this.userRow(row.userId))
      .filter((user) => user.deactivatedAt === null)
      .map(toUser);
  }

  async hasConfirmedActiveMember({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.memory.organizationUsers.some((row) => {
      if (row.organizationId !== organizationId || row.disabledAt !== null) return false;
      const user = this.userRow(row.userId);
      return user.deactivatedAt === null && user.emailVerified === true;
    });
  }

  async findMemberUsersIncludingDeactivated({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<User[]> {
    return this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId)
      .map((row) => toUser(this.userRow(row.userId)));
  }

  async findMembersWithDepartments({ organizationId }: { organizationId: string }): Promise<
    {
      userId: string;
      departmentId: string | null;
      disabledAt: Instant | null;
      user: { name: string | null; email: string | null };
    }[]
  > {
    return this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId)
      .map((row) => {
        const { name, email } = this.userRow(row.userId);
        return {
          userId: row.userId,
          departmentId: row.departmentId ?? null,
          disabledAt: row.disabledAt ?? null,
          user: { name, email },
        };
      });
  }

  async assignMemberDepartment(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    const row = this.memory.organizationUsers.find(
      (candidate) =>
        candidate.organizationId === input.organizationId && candidate.userId === input.userId,
    );
    if (!row) return false;
    row.departmentId = input.departmentId;
    return true;
  }

  async findTeamsWithDepartments({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ id: string; name: string; departmentId: string | null }[]> {
    return [...this.memory.teams.values()]
      .filter((team) => team.organizationId === organizationId)
      .map((team) => ({ id: team.id, name: team.name, departmentId: team.departmentId ?? null }))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  async assignTeamDepartment(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    const team = this.memory.teams.get(input.teamId);
    if (team?.organizationId !== input.organizationId) return false;
    team.departmentId = input.departmentId;
    return true;
  }

  async findMemberDepartments({
    organizationId,
    userIds,
  }: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<{ userId: string; departmentId: string | null }[]> {
    const wanted = new Set(userIds);
    return this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId && wanted.has(row.userId))
      .map((row) => ({ userId: row.userId, departmentId: row.departmentId ?? null }));
  }

  async findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]> {
    return this.memory.teamUsers
      .filter(
        (row) =>
          row.userId === input.userId &&
          this.memory.teams.get(row.teamId)?.organizationId === input.organizationId,
      )
      .map((row) => row.teamId);
  }

  async getRoleVersion(params: { organizationId: string; userId: string }): Promise<number> {
    const row = this.membershipRow(params);
    if (!row) throw new MemberNotFoundError(params.userId);
    return row.roleVersion ?? 0;
  }

  async isRoleChangeApplied(params: {
    organizationId: string;
    userId: string;
    changeId: string;
  }): Promise<boolean> {
    return this.membershipRow(params)?.lastRoleChangeId === params.changeId;
  }

  async getMembership(params: {
    organizationId: string;
    userId: string;
  }): Promise<OrganizationMemberSummary> {
    const row = this.membershipRow(params);
    if (!row) throw new MemberNotFoundError(params.userId);
    return this.memberSummary(row);
  }

  async findActiveAdministratorIds(params: { organizationId: string }): Promise<string[]> {
    return this.memory.organizationUsers
      .filter(
        (row) =>
          row.organizationId === params.organizationId &&
          row.role === OrganizationUserRole.ADMIN &&
          row.disabledAt === null,
      )
      .map((row) => row.userId);
  }

  async listAllMembers(params: {
    organizationId: string;
    includeDisabled: boolean;
    offset: number;
    limit: number;
  }): Promise<{ members: OrganizationMemberSummary[]; totalCount: number }> {
    const all = this.memory.organizationUsers
      .filter((row) => row.organizationId === params.organizationId)
      .filter((row) => params.includeDisabled || row.disabledAt === null)
      .toSorted((a, b) => a.userId.localeCompare(b.userId));
    const page = all.slice(params.offset, params.offset + params.limit);
    return { members: page.map((row) => this.memberSummary(row)), totalCount: all.length };
  }

  async findMemberTeamBindings(params: {
    organizationId: string;
    userId: string;
  }): Promise<MemberTeamBinding[]> {
    return this.memory.teamUsers
      .filter((row) => row.userId === params.userId)
      .flatMap((row) => {
        const team = this.memory.teams.get(row.teamId);
        if (!team || team.organizationId !== params.organizationId || team.isPersonal) return [];
        const customRole = row.customRoleId ? this.memory.customRoles.get(row.customRoleId) : null;
        return [
          {
            teamId: team.id,
            teamName: team.name,
            role: row.role,
            customRoleId: row.customRoleId,
            customRoleName: customRole?.name ?? null,
          },
        ];
      });
  }

  async readJoinerSeat({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<"MEMBER" | "DEVELOPER"> {
    return readJoinerRole(this.memory.organizations.get(organizationId)?.joinerRole);
  }

  async readDirectorySeat({ organizationId }: { organizationId: string }): Promise<DirectorySeat> {
    return readDirectorySeat(this.memory.organizations.get(organizationId)?.directorySeat);
  }

  async createMembership(input: {
    organizationId: string;
    userId: string;
    pendingAdmissionId: string;
    via: DeveloperAdmissionVia;
    seat: "MEMBER" | "DEVELOPER" | "EXTERNAL";
    pending: boolean;
    waitsForLite?: boolean;
    /** Where a join request was made, for the Developer admission audit row. */
    origin?: "web" | "cli";
    seatTakenAt?: Instant;
  }): Promise<OrganizationAdmission> {
    const { organizationId, userId, pendingAdmissionId, seat, pending, seatTakenAt } = input;
    const existing = this.membershipRow({ organizationId, userId });
    if (existing) {
      if (existing.role === OrganizationUserRole.DEVELOPER) {
        return { outcome: "already-present", seat: "DEVELOPER", pending: false };
      }
      if (existing.role === OrganizationUserRole.EXTERNAL) {
        const held = existing.disabledAt !== null;
        return { outcome: "already-present", seat: "EXTERNAL", pending: held };
      }
      return { outcome: "already-present", seat: "MEMBER", pending: false };
    }

    const now = nowInstant();
    this.memory.organizationUsers.push({
      userId,
      organizationId,
      role: seat,
      disabledAt: pending ? now : null,
      seatPendingSince: pending ? now : null,
      seatPendingLite: pending && input.waitsForLite === true,
      fullSeatSince: seatTakenAt ?? null,
      createdAt: now,
      updatedAt: now,
      pendingSsoGrantId: seat === "DEVELOPER" || pending ? null : pendingAdmissionId,
    });
    if (seatTakenAt) this.dropSeatHold({ organizationId, userId });
    return { outcome: "created", seat, pending };
  }

  async findSeatStandings(params: {
    organizationId: string;
    userId: string;
  }): Promise<MemberSeatStanding[]> {
    const row = this.membershipRow(params);
    if (!row) return [];
    const user = this.memory.users.get(row.userId);
    return [
      {
        role: row.role,
        disabledAt: row.disabledAt ?? null,
        createdAt: row.createdAt,
        fullSeatSince: row.fullSeatSince ?? null,
        seatPendingSince: row.seatPendingSince ?? null,
        seatPendingLite: row.seatPendingLite ?? false,
        email: user?.email ?? null,
        name: user?.name ?? null,
        billingOnly: row.billingOnly ?? false,
      },
    ];
  }

  async findWaitingMembers({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<WaitingMember[]> {
    return this.memory.organizationUsers
      .filter(
        (row) =>
          row.organizationId === organizationId &&
          row.disabledAt !== null &&
          (row.seatPendingSince ?? null) !== null &&
          row.seatPendingLite !== true,
      )
      .flatMap((row) =>
        row.seatPendingSince
          ? [
              {
                userId: row.userId,
                name: this.memory.users.get(row.userId)?.name ?? null,
                email: this.memory.users.get(row.userId)?.email ?? null,
                waitingSince: row.seatPendingSince,
              },
            ]
          : [],
      )
      .toSorted((a, b) => Temporal.Instant.compare(a.waitingSince, b.waitingSince));
  }

  async writeSeatHold({ hold }: { hold: SeatHold }): Promise<void> {
    this.putSeatHold(hold);
  }

  async takeHeldSeat({
    organizationId,
    userId,
    since,
    holdUserIds,
  }: {
    organizationId: string;
    userId: string;
    since: Instant;
    holdUserIds: readonly string[];
  }): Promise<void> {
    const row = this.membershipRow({ organizationId, userId });
    if (row) row.fullSeatSince = since;
    for (const holder of [userId, ...holdUserIds]) {
      this.dropSeatHold({ organizationId, userId: holder });
    }
  }

  /** Writes or replaces the person's seat hold, as the Postgres twin does in its transaction. */
  private putSeatHold(hold: SeatHold): void {
    this.dropSeatHold(hold);
    this.memory.seatHolds.push(hold);
  }

  private dropSeatHold({ organizationId, userId }: { organizationId: string; userId: string }) {
    const kept = this.memory.seatHolds.filter(
      (hold) => !(hold.organizationId === organizationId && hold.userId === userId),
    );
    this.memory.seatHolds.splice(0, this.memory.seatHolds.length, ...kept);
  }

  /** Applies a seat transition to the membership row and the holds. */
  private applySeatTransition({
    row,
    seat,
  }: {
    row: { organizationId: string; userId: string; fullSeatSince?: Instant | null };
    seat: SeatTransition | undefined;
  }): void {
    if (!seat || seat.kind === "unchanged") return;
    if (seat.kind === "taken") {
      this.dropSeatHold(row);
      row.fullSeatSince = seat.since;
      return;
    }
    if (seat.hold) this.putSeatHold(seat.hold);
    row.fullSeatSince = null;
  }

  async findMembershipStates({ userId }: { userId: string }): Promise<
    {
      organizationId: string;
      organizationName: string;
      role: OrganizationUserRole;
      disabled: boolean;
    }[]
  > {
    return this.memory.organizationUsers
      .filter((row) => row.userId === userId)
      .map((row) => ({
        organizationId: row.organizationId,
        organizationName: this.memory.organizations.get(row.organizationId)?.name ?? "",
        role: row.role,
        disabled: row.disabledAt !== null,
      }));
  }

  async countMembershipsForUser({ userId }: { userId: string }): Promise<number> {
    return this.memory.organizationUsers.filter((row) => row.userId === userId).length;
  }

  async deleteMember(input: DeleteMemberInput): Promise<string[]> {
    const { organizationId, userId } = input;
    const row = this.membershipRow({ organizationId, userId });
    if (!row) throw new MemberNotFoundError(userId);
    await this.assertRemovalKeepsAnActiveAdmin({ organizationId, member: row });
    await this.recordMissingFounders({ organizationIds: [organizationId] });
    const heldFullSeat = await this.holdsFullSeat({ organizationId, userId });
    if (input.seatHold) this.putSeatHold(input.seatHold);

    this.memory.organizationUsers.splice(
      0,
      this.memory.organizationUsers.length,
      ...this.memory.organizationUsers.filter(
        (candidate) =>
          !(candidate.organizationId === organizationId && candidate.userId === userId),
      ),
    );
    const teamIds = new Set(this.teamsOf(organizationId).map((team) => team.id));
    this.memory.teamUsers.splice(
      0,
      this.memory.teamUsers.length,
      ...this.memory.teamUsers.filter(
        (candidate) => candidate.userId !== userId || !teamIds.has(candidate.teamId),
      ),
    );
    for (const group of this.memory.groups.values()) {
      if (group.organizationId === organizationId) group.memberIds.delete(userId);
    }

    const archivedAt = nowInstant();
    this.memory.memberDepartures.push({
      organizationId,
      userId,
      occurredAt: archivedAt,
      heldFullSeat,
    });
    const archivedTeamIds: string[] = [];
    for (const team of this.teamsOf(organizationId)) {
      if (team.ownerUserId !== userId || !team.isPersonal || team.archivedAt) continue;
      team.archivedAt = archivedAt;
      archivedTeamIds.push(team.id);
    }
    return archivedTeamIds;
  }

  /** Classified as the seat twin classifies it, read before the removal or disable. */
  private async holdsFullSeat({
    organizationId,
    userId,
  }: {
    organizationId: string;
    userId: string;
  }): Promise<boolean> {
    const seats = MemoryOrganizationSeatRepository.create({ memory: this.memory });
    return (await seats.findFullSeatHolderIds(organizationId)).includes(userId);
  }

  async findUnfinishedSeatAdmissions({
    limit,
  }: {
    limit: number;
  }): Promise<UnfinishedSeatAdmission[]> {
    return this.memory.organizationUsers
      .filter(
        (row) =>
          row.pendingSsoGrantId != null &&
          row.disabledAt === null &&
          row.fullSeatSince != null &&
          row.role === OrganizationUserRole.MEMBER,
      )
      .toSorted((a, b) => a.updatedAt.epochMilliseconds - b.updatedAt.epochMilliseconds)
      .slice(0, limit)
      .map((row) => ({
        organizationId: row.organizationId,
        userId: row.userId,
        grantId: row.pendingSsoGrantId ?? "",
      }));
  }

  async admitWaitingMember(input: AdmitWaitingMemberInput): Promise<boolean> {
    const row = this.membershipRow(input);
    if (!row || row.disabledAt === null || row.seatPendingSince == null) return false;
    const lite = input.heldFor === "lite";
    if ((row.seatPendingLite === true) !== lite) return false;
    row.role = lite ? OrganizationUserRole.EXTERNAL : OrganizationUserRole.MEMBER;
    row.billingOnly = false;
    row.disabledAt = null;
    row.seatPendingSince = null;
    row.seatPendingLite = false;
    row.pendingSsoGrantId = input.pendingAdmissionId;
    row.roleVersion = (row.roleVersion ?? 0) + 1;
    row.lastRoleChangeId = null;
    this.applySeatTransition({ row, seat: input.seat });
    row.updatedAt = nowInstant();
    return true;
  }

  async setMemberDisabled(input: SetMemberDisabledInput): Promise<void> {
    const row = this.membershipRow(input);
    if (!row) throw new MemberNotFoundError(input.userId);
    if (input.disabled && row.role === OrganizationUserRole.ADMIN) {
      const activeAdmins = this.activeAdminCount(input.organizationId);
      if (isLastAdmin({ adminCount: activeAdmins })) throw new CannotDisableLastAdminError();
    }
    const heldFullSeat = input.disabled
      ? await this.holdsFullSeat({ organizationId: input.organizationId, userId: input.userId })
      : false;
    row.disabledAt = input.disabled ? nowInstant() : null;
    if (!input.disabled) {
      row.seatPendingSince = null;
      row.seatPendingLite = false;
    }
    this.applySeatTransition({ row, seat: input.seat });
    row.updatedAt = nowInstant();
    if (row.disabledAt) {
      this.memory.memberDepartures.push({
        organizationId: input.organizationId,
        userId: input.userId,
        occurredAt: row.disabledAt,
        heldFullSeat,
      });
    }
  }

  async findPersonalTeamsInScopes(params: {
    scopes: { scopeType: GrantScopeTier; scopeId: string }[];
  }): Promise<{ name: string }[]> {
    const reached: { name: string }[] = [];
    for (const scope of params.scopes) {
      if (scope.scopeType !== GrantScopeTier.TEAM) continue;
      const team = this.memory.teams.get(scope.scopeId);
      if (team?.isPersonal) reached.push({ name: team.name });
    }
    for (const scope of params.scopes) {
      if (scope.scopeType !== GrantScopeTier.PROJECT) continue;
      const project = this.memory.projects.get(scope.scopeId);
      const team = project ? this.memory.teams.get(project.teamId) : undefined;
      if (team && (project?.isPersonal || team.isPersonal)) reached.push({ name: team.name });
    }
    return reached;
  }

  async findSharedTeamIds({ organizationId }: { organizationId: string }): Promise<string[]> {
    return this.teamsOf(organizationId)
      .filter((team) => !team.isPersonal)
      .map((team) => team.id);
  }

  async findTeamGrants({
    organizationId,
    userId,
    teamIds,
  }: {
    organizationId: string;
    userId: string;
    teamIds: string[];
  }): Promise<{ scopeId: string; role: TeamUserRole; customRoleId: string | null }[]> {
    return this.memory.teamUsers
      .filter((row) => row.userId === userId && teamIds.includes(row.teamId))
      .filter((row) => this.memory.teams.get(row.teamId)?.organizationId === organizationId)
      .map((row) => ({ scopeId: row.teamId, role: row.role, customRoleId: row.customRoleId }));
  }

  async findCustomRolePermissions({
    organizationId,
    customRoleIds,
  }: {
    organizationId: string;
    customRoleIds: string[];
  }): Promise<unknown[]> {
    return customRoleIds.flatMap((id) => {
      const role = this.memory.customRoles.get(id);
      return role && role.organizationId === organizationId ? [role.permissions] : [];
    });
  }

  private assertCustomRolesAssignable({
    organizationId,
    updates,
  }: {
    organizationId: string;
    updates: UpdateMemberRoleInput["effectiveTeamRoleUpdates"];
  }): void {
    for (const update of updates) {
      if (!isCustomRole(update.role) || !update.customRoleId) continue;
      if (!this.isAssignable({ customRoleId: update.customRoleId, organizationId })) {
        throw new NotFoundError("custom_role_not_found", {
          resource: "CustomRole",
          id: update.customRoleId,
        });
      }
    }
  }

  async updateMemberRole(input: UpdateMemberRoleInput): Promise<UpdateMemberRoleResult> {
    const { organizationId, userId, role, effectiveTeamRoleUpdates } = input;
    const row = this.membershipRow({ organizationId, userId });
    if (!row) throw new MemberNotFoundError(userId);
    // As the ledger does: a role's grants land only on a live membership.
    if (row.disabledAt) throw new BindingMissingError();
    const roleVersion = row.roleVersion ?? 0;
    if (input.expectedRoleVersion !== undefined && input.expectedRoleVersion !== roleVersion) {
      throw new RoleVersionMovedError(userId, row.lastRoleChangeId ?? null);
    }

    if (isAdminDemotion({ currentRole: row.role, role })) {
      if (
        isLastAdmin({
          adminCount: this.activeAdminCount(organizationId, { includeDisabled: true }),
        })
      ) {
        throw new CannotDemoteLastAdminError();
      }
    }
    this.assertCustomRolesAssignable({ organizationId, updates: effectiveTeamRoleUpdates });
    row.role = role;
    row.billingOnly = false;
    row.roleVersion = roleVersion + 1;
    row.lastRoleChangeId = input.roleChangeId ?? null;
    row.updatedAt = nowInstant();
    this.applySeatTransition({ row, seat: input.seat });
    this.applyDeveloperSeat({ organizationId, userId, role });

    const teamsLeftWithoutAdmin: { id: string; name: string }[] = [];
    for (const update of effectiveTeamRoleUpdates) {
      const teamUser = this.memory.teamUsers.find(
        (candidate) => candidate.teamId === update.teamId && candidate.userId === userId,
      );
      if (!teamUser) continue;
      teamUser.role = update.role as TeamUserRole;
      teamUser.customRoleId = update.customRoleId ?? null;
      teamUser.updatedAt = nowInstant();
    }

    if (this.activeAdminCount(organizationId, { includeDisabled: true }) === 0) {
      throw new CannotDemoteLastAdminError();
    }

    return { teamsLeftWithoutAdmin };
  }

  /** A move onto the Developer seat (ADR-171) keeps the personal team, leaves every shared one. */
  private applyDeveloperSeat({
    organizationId,
    userId,
    role,
  }: {
    organizationId: string;
    userId: string;
    role: OrganizationUserRole;
  }): void {
    if (role !== "DEVELOPER") return;
    for (let index = this.memory.teamUsers.length - 1; index >= 0; index -= 1) {
      const teamUser = this.memory.teamUsers[index];
      const team = teamUser ? this.memory.teams.get(teamUser.teamId) : undefined;
      if (teamUser?.userId !== userId || team?.organizationId !== organizationId) continue;
      if (!team.isPersonal) this.memory.teamUsers.splice(index, 1);
    }
  }

  async updateTeamMemberRole(input: UpdateTeamMemberRoleInput): Promise<void> {
    const { teamId, userId, role, customRoleId } = input;
    const team = this.memory.teams.get(teamId);
    if (!team) throw new TeamNotFoundError(teamId);
    if (customRoleId && !this.isAssignable({ customRoleId, organizationId: team.organizationId })) {
      throw new CustomRoleNotAssignableError(customRoleId);
    }
    const teamUser = this.memory.teamUsers.find(
      (candidate) => candidate.teamId === teamId && candidate.userId === userId,
    );
    if (!teamUser) throw new MemberNotFoundError(userId);
    teamUser.role = (customRoleId ? "CUSTOM" : role) as TeamUserRole;
    teamUser.customRoleId = customRoleId ?? null;
    teamUser.updatedAt = nowInstant();
  }

  async getAuditLogs(
    filters: AuditLogFilters,
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }> {
    const rows = this.memory.auditLogs
      .filter((row) => matchesAuditFilters(row, filters))
      .toSorted((a, b) => b.createdAt.epochMilliseconds - a.createdAt.epochMilliseconds);
    const page = rows.slice(filters.pageOffset, filters.pageOffset + filters.pageSize);

    return {
      totalCount: rows.length,
      auditLogs: page.map((row) =>
        this.enrichedAuditLog({ row, organizationId: filters.organizationId }),
      ),
    };
  }

  // -- shared reads ------------------------------------------------------

  private enrichedAuditLog({
    row,
    organizationId,
  }: {
    row: MemoryAuditLogRow;
    organizationId: string;
  }): EnrichedAuditLog {
    const findProject = (id: string) => {
      const found = this.memory.projects.get(id);
      const team = found && this.memory.teams.get(found.teamId);
      return team?.organizationId === organizationId ? found : undefined;
    };
    const isGateway = row.action.startsWith("gateway.");
    const user = row.userId ? this.memory.users.get(row.userId) : undefined;
    const project = row.projectId ? findProject(row.projectId) : undefined;
    const actorUserId =
      row.actorUserId ??
      auditImpersonationMetadataSchema.safeParse(row.metadata).data?.impersonatorId ??
      null;
    const actor = actorUserId ? this.memory.users.get(actorUserId) : undefined;
    return {
      id: row.id,
      createdAt: row.createdAt,
      userId: row.userId,
      organizationId: row.organizationId,
      projectId: row.projectId,
      action: row.action,
      payload: isGateway ? (row.after ?? row.before ?? null) : row.payload,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      error: row.error,
      args: isGateway ? { before: row.before, after: row.after } : row.args,
      user: user ? { id: user.id, name: user.name, email: user.email } : null,
      project: project ? { id: project.id, name: project.name } : null,
      ...auditLookProjects({ row, findName: (id) => findProject(id)?.name }),
      source: isGateway ? "gateway" : "platform",
      targetKind: row.targetKind,
      targetId: row.targetId,
      targetName: pickAuditTargetName({
        metadata: row.metadata,
        receiver: this.memory.users.get(extractAuditRightReceiverId(row) ?? ""),
      }),
      before: row.before,
      after: row.after,
      actorUserId,
      actorUser: actor ? { id: actor.id, name: actor.name, email: actor.email } : null,
      staffAccess: extractAuditStaffAccess({ action: row.action, metadata: row.metadata }) ?? null,
      ...auditOriginOf({
        metadata: row.metadata,
        action: row.action,
        args: row.args,
        userId: row.userId,
      }),
    };
  }

  private membershipRow(params: { organizationId: string; userId: string }) {
    return this.memory.organizationUsers.find(
      (row) => row.organizationId === params.organizationId && row.userId === params.userId,
    );
  }

  /** The joined person, or a bare placeholder for a membership with no seeded user row. */
  private userRow(userId: string): MemoryUserRow {
    return (
      this.memory.users.get(userId) ?? { id: userId, name: null, email: null, deactivatedAt: null }
    );
  }

  private memberSummary(row: {
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
    disabledAt: Instant | null;
    createdAt: Instant;
    updatedAt: Instant;
    billingOnly?: boolean;
  }): OrganizationMemberSummary {
    const user = this.userRow(row.userId);
    return {
      userId: row.userId,
      organizationId: row.organizationId,
      role: row.role,
      ...(row.billingOnly ? { billingOnly: true } : {}),
      disabledAt: row.disabledAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      user: { id: row.userId, name: user?.name ?? null, email: user?.email ?? null },
    };
  }

  private memberWithUser(row: {
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
    disabledAt: Instant | null;
    seatPendingSince?: Instant | null;
    createdAt: Instant;
    updatedAt: Instant;
    billingOnly?: boolean;
  }): OrganizationMemberWithUser {
    const user = toUser(this.userRow(row.userId));
    const teamMemberships = this.memory.teamUsers
      .filter((teamUser) => teamUser.userId === row.userId)
      .flatMap((teamUser) => {
        const team = this.memory.teams.get(teamUser.teamId);
        if (!team || team.archivedAt) return [];
        return [
          {
            userId: teamUser.userId,
            teamId: teamUser.teamId,
            role: teamUser.role,
            assignedRoleId: teamUser.customRoleId,
            createdAt: teamUser.createdAt,
            updatedAt: teamUser.updatedAt,
            team: this.teamRowToTeam(team),
            assignedRole: null,
          },
        ];
      });

    return {
      userId: row.userId,
      organizationId: row.organizationId,
      role: row.role,
      disabledAt: row.disabledAt,
      seatPendingSince: row.seatPendingSince ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      departmentId: null,
      ...(row.billingOnly ? { billingOnly: true } : {}),
      user: { ...user, teamMemberships },
    };
  }

  private fullyLoadedOrganization(
    organization: MemoryOrganizationRow,
    userId: string,
  ): FullyLoadedOrganization {
    const organizationId = organization.id;
    const members = this.memory.organizationUsers
      .filter((row) => row.organizationId === organizationId && row.userId === userId)
      .map((row) => this.memberSummaryAsOrganizationUser(row));
    const teams = this.teamsOf(organizationId)
      .filter((team) => team.archivedAt === null)
      .map((team) => {
        const projects = [...this.memory.projects.values()].filter(
          (project) => project.teamId === team.id && project.archivedAt === null,
        );
        const teamMembers = this.memory.teamUsers
          .filter((teamUser) => teamUser.teamId === team.id)
          .map((teamUser) => ({
            userId: teamUser.userId,
            teamId: teamUser.teamId,
            role: teamUser.role,
            assignedRoleId: teamUser.customRoleId,
            createdAt: teamUser.createdAt,
            updatedAt: teamUser.updatedAt,
            assignedRole: null,
          }));
        return {
          ...this.teamRowToTeam(team),
          projects: projects.map((project) => this.projectRowToRow(project)),
          members: teamMembers,
        };
      });

    return { ...organizationOfRow(organization), members, teams };
  }

  private memberSummaryAsOrganizationUser(row: {
    userId: string;
    organizationId: string;
    role: OrganizationUserRole;
    disabledAt: Instant | null;
    createdAt: Instant;
    updatedAt: Instant;
  }) {
    return { ...row, departmentId: null };
  }

  private teamRowToTeam(team: MemoryTeamRow) {
    return {
      id: team.id,
      name: team.name,
      slug: team.slug,
      organizationId: team.organizationId,
      createdAt: team.createdAt,
      updatedAt: team.updatedAt,
      archivedAt: team.archivedAt,
      isPersonal: team.isPersonal,
      ownerUserId: team.ownerUserId,
      departmentId: null,
    };
  }

  private projectRowToRow(project: {
    id: string;
    name: string;
    slug: string;
    apiKey: string;
    lwqlKey?: string;
    teamId: string;
    isPersonal: boolean;
    ownerUserId: string | null;
    organizationId: string | null;
    archivedAt: Instant | null;
    createdAt: Instant;
  }) {
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      apiKey: project.apiKey,
      lwqlKey: project.lwqlKey ?? "",
      teamId: project.teamId,
      language: "",
      framework: "",
      kind: "product",
      firstMessage: false,
      integrated: false,
      createdAt: project.createdAt,
      updatedAt: project.createdAt,
      userLinkTemplate: null,
      traceSharingEnabled: false,
      presenceEnabled: false,
      s3Endpoint: null,
      s3AccessKeyId: null,
      s3SecretAccessKey: null,
      s3Bucket: null,
      archivedAt: project.archivedAt,
      isPersonal: project.isPersonal,
      ownerUserId: project.ownerUserId,
      personalFeatures: null,
      departmentId: null,
      langyEgressAllowlist: null,
      lastCodingAgentSessionAt: null,
      lastCodingAgentPullRequestAt: null,
    };
  }

  private teamsOf(organizationId: string): MemoryTeamRow[] {
    return [...this.memory.teams.values()].filter((team) => team.organizationId === organizationId);
  }

  private findOrganizationBySlug(slug: string) {
    return [...this.memory.organizations.values()].find(
      (organization) => organization.slug === slug,
    );
  }

  private activeAdminCount(
    organizationId: string,
    options: { includeDisabled?: boolean } = {},
  ): number {
    return this.memory.organizationUsers.filter(
      (row) =>
        row.organizationId === organizationId &&
        row.role === OrganizationUserRole.ADMIN &&
        (options.includeDisabled || row.disabledAt === null),
    ).length;
  }

  private createTeamRow(input: {
    teamId: string;
    name: string;
    slug: string;
    organizationId: string;
  }): MemoryTeamRow {
    const now = nowInstant();
    const team: MemoryTeamRow = {
      id: input.teamId,
      name: input.name,
      slug: input.slug,
      organizationId: input.organizationId,
      isPersonal: false,
      ownerUserId: null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.memory.teams.set(team.id, team);
    return team;
  }

  private isAssignable({
    customRoleId,
    organizationId,
  }: {
    customRoleId: string;
    organizationId: string;
  }): boolean {
    const customRole = this.memory.customRoles.get(customRoleId) ?? null;
    return isAssignableCustomRole({ customRole, organizationId });
  }

  private async assertRemovalKeepsAnActiveAdmin({
    organizationId,
    member,
  }: {
    organizationId: string;
    member: { role: OrganizationUserRole; disabledAt: Instant | null };
  }): Promise<void> {
    if (!isActiveAdmin(member)) return;
    if (isLastAdmin({ adminCount: this.activeAdminCount(organizationId) })) {
      throw new CannotRemoveLastAdminError();
    }
  }
}
