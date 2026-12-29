// biome-ignore-all lint/suspicious/noEmptyBlockStatements: Null* repos are intentional no-ops.

import type { AuthzGrantCaller, GrantScopeTier } from "@langwatch/authz-contract";
import type {
  EnrichedAuditLog as ContractEnrichedAuditLog,
  FullyLoadedOrganization,
  Organization,
  OrganizationFounding,
  SignUpMembership,
  OrganizationIntent,
  OrganizationUser,
  OrganizationUserRole,
  OrganizationWithMembersAndTheirTeams,
  PricingModel,
  TeamUserRole,
  User,
  OrganizationAdmission,
  DirectorySeat,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { DeveloperAdmissionVia } from "../rules/admission-audit.rules.ts";
import type { TeamRoleUpdateOrigin } from "../services/compute-effective-team-role-updates.service.ts";
import type { SeatHold, SeatTransition } from "./seat-hold.repository.ts";

export type OrganizationMemberWithUser = OrganizationWithMembersAndTheirTeams["members"][number];

/**
 * Input for creating an organization and assigning the user as admin.
 */
export interface CreateAndAssignInput {
  userId: string;
  orgId: string;
  orgName: string;
  orgSlug: string;
  teamId: string;
  teamSlug: string;
  phoneNumber?: string;
  signUpData?: Record<string, unknown>;
  /** ADR-038 signup intent; undefined/null persists NULL (legacy default). */
  primaryIntent?: OrganizationIntent | null;
  pricingModel: PricingModel;
}

/**
 * Result of creating an organization and team.
 */
export interface CreateAndAssignResult {
  organization: { id: string; name: string };
  team: { id: string; slug: string; name: string };
}

/** A sign-up's organization; `grantsConfirmed` is false while the founder's grants still land. */
export interface FounderOrganizationCreated extends CreateAndAssignResult {
  grantsConfirmed: boolean;
}

/**
 * Input for creating an organization with no user attached: the instance provisioning path.
 * Unlike {@link CreateAndAssignInput}, no member is assigned — an admin API key mints afterwards.
 */
export interface CreateForProvisioningInput {
  orgId: string;
  orgName: string;
  orgSlug: string;
  teamId: string;
  teamSlug: string;
  pricingModel: PricingModel;
}

/**
 * One organization as the instance provisioning surface reads it back: the natural key
 * (`slug`) plus enough to tell entries apart. Deliberately not the settings shape: an
 * instance administrator lists organizations to find one, not to manage it.
 */
export interface OrganizationProvisioningSummary {
  id: string;
  name: string;
  slug: string;
  createdAt: Organization["createdAt"];
}

/**
 * Filter parameters for fetching audit logs.
 */
export interface AuditLogFilters {
  organizationId: string;
  projectId?: string;
  userId?: string;
  pageOffset: number;
  pageSize: number;
  action?: string;
  startDate?: number;
  endDate?: number;
  /**
   * Filter by gateway-resource kind, e.g. "virtual_key" / "budget" /
   * "provider_binding" / "cache_rule". Only matches rows where the gateway
   * services populated `targetKind` — platform-shape rows have null here.
   */
  targetKind?: string;
  /**
   * Filter to a single target-resource id. Used by the VK/Budget detail
   * page deep-link pattern; pairs with `targetKind` for type safety.
   */
  targetId?: string;
  /** Rows that record a look into this owner's personal project, however many each covers. */
  lookedInto?: Readonly<{ projectId: string; ownerUserId: string }>;
}

/** Enriched audit log entry: the contract's row, which both twins produce. */
export type EnrichedAuditLog = ContractEnrichedAuditLog;

/**
 * A membership row with the user it belongs to, as the members management
 * surface lists it. `disabledAt` is exposed rather than filtered so an admin
 * can see who is disabled in order to re-enable them.
 */
export interface OrganizationMemberSummary {
  userId: string;
  organizationId: string;
  role: OrganizationUserRole;
  disabledAt: OrganizationUser["disabledAt"];
  createdAt: OrganizationUser["createdAt"];
  updatedAt: OrganizationUser["updatedAt"];
  user: { id: string; name: string | null; email: string | null };
  /** A Billing-only member (ADR-205): no team, no seat. */
  billingOnly?: boolean;
}

/**
 * One team the member reaches through a TEAM-scoped role binding. Personal
 * workspaces are excluded: they are not access an administrator granted or
 * can take away, so the management surfaces never list them.
 */
export interface MemberTeamBinding {
  teamId: string;
  teamName: string;
  role: TeamUserRole;
  customRoleId: string | null;
  customRoleName: string | null;
}

/**
 * Input for deleting a member from an organization.
 */
export interface DeleteMemberInput {
  organizationId: string;
  userId: string;
  /**
   * Who removed them, when a person did. A service credential acts as
   * nobody, so this is null there and the revocation is attributed to the
   * organization service itself.
   */
  actingUserId?: string | null;
  /** The full seat the removal leaves counted, written in the same transaction. */
  seatHold?: SeatHold | null;
}

/**
 * Input for disabling or re-enabling a membership. Disabling revokes the
 * person's access to this organization and returns their licensed seat,
 * without touching their role, department or history.
 */
export interface SetMemberDisabledInput {
  organizationId: string;
  userId: string;
  disabled: boolean;
  /** What the change does to the person's full seat; absent leaves it as it stands. */
  seat?: SeatTransition;
  /** Who disabled or re-enabled them; null for a service credential. */
  actorUserId?: string | null;
}

/** A waiting person given a full seat: their row becomes an enabled MEMBER awaiting its grant. */
export interface AdmitWaitingMemberInput {
  organizationId: string;
  userId: string;
  /** The grant the admission attaches next, so an unfinished one resumes (ADR-129). */
  pendingAdmissionId: string;
  seat: SeatTransition;
  /** Who gave them the seat; null for a service credential or the system. */
  actorUserId?: string | null;
  /** The seat they were held for: a Lite Member seat keeps the Lite role. Full by default. */
  heldFor?: "full" | "lite";
}

/**
 * Input for updating a member's organization role and cascading team roles.
 */
export interface UpdateMemberRoleInput {
  organizationId: string;
  userId: string;
  role: OrganizationUserRole;
  effectiveTeamRoleUpdates: {
    teamId: string;
    role: string;
    customRoleId?: string;
    origin: TeamRoleUpdateOrigin;
  }[];
  /**
   * Null when the actor is a service credential rather than a person. Only
   * self-comparisons read this, and a service credential is never the target
   * member, so null simply keeps every self branch closed.
   */
  currentUserId: string | null;
  /** Whose holdings bound the grants this change writes (authz refuses anything beyond them). */
  caller: AuthzGrantCaller;
  /** What the change does to the person's full seat; absent leaves it as it stands. */
  seat?: SeatTransition;
  /** Writes only while the member's role version still reads this; else `RoleVersionMovedError`. */
  expectedRoleVersion?: number;
  /** The paid role change this write applies, stored with it; any other role write clears it. */
  roleChangeId?: string;
}

/**
 * A role write that expected a role version another role write already moved; nothing written.
 * `appliedChangeId` names the paid role change the newest write applied, null for a direct one.
 */
export class RoleVersionMovedError extends Error {
  constructor(
    userId: string,
    readonly appliedChangeId: string | null,
  ) {
    super(`The role of member ${userId} changed since the expected role version`);
    this.name = "RoleVersionMovedError";
  }
}

/** A membership as the seat hold rule reads it (seat-rotation.feature). */
export interface MemberSeatStanding {
  role: OrganizationUserRole;
  disabledAt: Instant | null;
  createdAt: Instant;
  /** When the full seat held now was taken; null reads as `createdAt`. */
  fullSeatSince: Instant | null;
  /** Set while admission keeps the person waiting for a seat. */
  seatPendingSince: Instant | null;
  /** The person waits for a Lite Member seat, never a full one. */
  seatPendingLite?: boolean;
  email: string | null;
  name: string | null;
  /** A Billing-only member holds no seat (ADR-205). */
  billingOnly?: boolean;
}

/** A person admission left waiting for a seat. */
/** A waiting person given a seat whose grant has not landed: the admission to finish. */
export interface UnfinishedSeatAdmission {
  organizationId: string;
  userId: string;
  grantId: string;
}

export interface WaitingMember {
  userId: string;
  name: string | null;
  email: string | null;
  waitingSince: Instant;
}

/**
 * What the seat change did that the admin who made it would not otherwise see.
 */
export interface UpdateMemberRoleResult {
  teamsLeftWithoutAdmin: { id: string; name: string }[];
}

/**
 * Input for updating a team member's role.
 */
export interface UpdateTeamMemberRoleInput {
  teamId: string;
  userId: string;
  role: TeamUserRole;
  customRoleId?: string;
  currentUserId: string;
  caller: AuthzGrantCaller;
}

/** One page of the founders step; `recorded` counts the organizations that had none. */
export type FoundersPage = {
  lastOrganizationId: string | null;
  organizations: number;
  recorded: number;
};

export abstract class OrganizationMembershipRepository {
  abstract findUserOrgRoleByTeamId(params: {
    userId: string;
    teamId: string;
  }): Promise<OrganizationUserRole | null>;
  /** Throws `OrganizationNotFoundError`; a null intent is a legacy organization. */
  abstract getOrganizationIntent(
    organizationId: string,
  ): Promise<{ primaryIntent: OrganizationIntent | null }>;

  // --- New methods for router delegation ---

  abstract createAndAssign(input: CreateAndAssignInput): Promise<FounderOrganizationCreated>;

  /**
   * Creates an organization and its default team with no user attached (the instance
   * provisioning path). Throws `OrganizationSlugTakenError` when the slug is already
   * claimed, so provisioning tools get a deterministic 409 on the natural key.
   */
  abstract createForProvisioning(input: CreateForProvisioningInput): Promise<CreateAndAssignResult>;

  /**
   * The hidden system organization and its team: the existing one, or the one this call (or a
   * racing one, by slug) created.
   */
  abstract createSystemOrFind(
    input: Omit<CreateForProvisioningInput, "pricingModel">,
  ): Promise<{ id: string }>;

  /** Every customer organization on the instance, newest first. Instance-admin only. */
  abstract findAllProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]>;

  /** Throws `OrganizationNotFoundError`. */
  abstract getProvisioningSummaryById(
    organizationId: string,
  ): Promise<OrganizationProvisioningSummary>;

  /**
   * Removes an organization a provisioning run created but could not finish.
   * Scoped to what provisioning creates before the first member ever signs
   * in: role bindings, API keys, prompt tags, teams and the organization row.
   */
  abstract deleteProvisionedOrganization(organizationId: string): Promise<void>;

  /** Marks an organization as a self-hosted licence customer. Idempotent. */
  abstract markSelfHostedCustomer(organizationId: string): Promise<void>;

  /** Every organization marked as a self-hosted licence customer. */
  abstract findSelfHostedCustomers(): Promise<
    { organizationId: string; organizationName: string }[]
  >;

  /** Organizations founded in the window with their founders, and the founders' memberships
   *  up to `followUntilMs`. */
  abstract findFoundedBetween(input: {
    fromMs: number;
    toMs: number;
    followUntilMs: number;
  }): Promise<OrganizationFounding[]>;

  /** The person's enabled memberships with each organization's sign-up answers. */
  abstract findSignUpMemberships(userId: string): Promise<SignUpMembership[]>;

  /** The organization's oldest membership with its name; empty where it has none. */
  abstract findRepresentatives(
    organizationId: string,
  ): Promise<{ userId: string; organizationName: string }[]>;

  /** Each organization with its and its projects' S3 endpoint and access key opened. */
  abstract findAllForUser(params: {
    userId: string;
    isDemo: boolean;
    demoProjectUserId: string;
    demoProjectId: string;
  }): Promise<FullyLoadedOrganization[]>;

  abstract findOrganizationWithMembers(params: {
    organizationId: string;
    userId: string;
    includeDeactivated: boolean;
  }): Promise<OrganizationWithMembersAndTheirTeams | null>;

  abstract findMemberById(params: {
    organizationId: string;
    userId: string;
    currentUserId: string;
  }): Promise<OrganizationMemberWithUser | null>;

  abstract findActiveMemberUsers(organizationId: string): Promise<User[]>;

  /** Whether an enabled membership of an active, confirmed person exists (ADR-220 decision 4). */
  abstract hasConfirmedActiveMember(input: { organizationId: string }): Promise<boolean>;

  abstract findMemberUsersIncludingDeactivated(input: { organizationId: string }): Promise<User[]>;

  abstract findMembersWithDepartments(input: { organizationId: string }): Promise<
    {
      userId: string;
      departmentId: string | null;
      disabledAt: Instant | null;
      user: { name: string | null; email: string | null };
    }[]
  >;

  /** The column only; governance owns the dated history (main `department.service.ts:229-282`). */
  abstract assignMemberDepartment(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<boolean>;

  abstract findTeamsWithDepartments(input: {
    organizationId: string;
  }): Promise<{ id: string; name: string; departmentId: string | null }[]>;

  abstract assignTeamDepartment(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<boolean>;

  abstract findMemberDepartments(input: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<{ userId: string; departmentId: string | null }[]>;

  abstract findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]>;

  /**
   * A single membership row with its user, disabled or not; throws `MemberNotFoundError`. Unlike
   * `findMemberById` there is no caller pre-check: the management surface
   * authenticates through the organization credential, not a session user.
   */
  abstract getMembership: (params: {
    organizationId: string;
    userId: string;
  }) => Promise<OrganizationMemberSummary>;

  /** The member's role version: every role write moves it by one. Throws `MemberNotFoundError`. */
  abstract getRoleVersion(params: { organizationId: string; userId: string }): Promise<number>;

  /** Whether the member's newest role write applied this paid change (`lastRoleChangeId`). */
  abstract isRoleChangeApplied(params: {
    organizationId: string;
    userId: string;
    changeId: string;
  }): Promise<boolean>;

  // listAllMembers and the members through updateTeamMemberRole below are
  // function-typed properties, not method shorthand, so test mocks can be
  // asserted on directly without tripping `unbound-method`.

  /**
   * Every administrator who can still sign in. A list rather than a count:
   * the last-administrator rule is the service's, and "is this person the
   * only one left" is a question a count cannot answer on its own.
   */
  abstract findActiveAdministratorIds: (params: { organizationId: string }) => Promise<string[]>;

  /** Every member of the organization, disabled ones included. */
  abstract findMemberUserIds(params: { organizationId: string }): Promise<string[]>;

  /**
   * Who created the organization, still a member or not. With none recorded, its earliest member
   * is recorded and answered, so the answer never moves to somebody else; null with no member.
   */
  abstract findFounderUserId(params: { organizationId: string }): Promise<string | null>;

  /** Records the earliest member as founder of each organization without one; answers how many. */
  abstract recordMissingFounders(params: { organizationIds: readonly string[] }): Promise<number>;

  /** The same for one page of organizations by id; a dry run counts them and records nothing. */
  abstract recordFoundersPage(params: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<FoundersPage>;

  /** Which of these people arrived on an invitation this organization sent and they accepted. */
  abstract findInvitedMemberIds(params: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<string[]>;

  /** Paginated membership list for the management surface. */
  abstract listAllMembers: (params: {
    organizationId: string;
    includeDisabled: boolean;
    offset: number;
    limit: number;
  }) => Promise<{ members: OrganizationMemberSummary[]; totalCount: number }>;

  /**
   * The member's TEAM-scoped role bindings with team names, personal
   * workspaces excluded.
   */
  abstract findMemberTeamBindings: (params: {
    organizationId: string;
    userId: string;
  }) => Promise<MemberTeamBinding[]>;

  /** The seat a joiner lands on when nobody decided one (ADR-171). */
  abstract readJoinerSeat: (input: { organizationId: string }) => Promise<"MEMBER" | "DEVELOPER">;

  /** The seat a first single sign-on lands on while one is free (seat-limit-at-provisioning). */
  abstract readDirectorySeat: (input: { organizationId: string }) => Promise<DirectorySeat>;

  /**
   * Writes the seat the service decided (ADR-171): a MEMBER carries the grant intent an
   * unfinished admission resumes from (ADR-129), any other seat none; `pending` writes it disabled.
   * A row already there is `"already-present"`, answered from that row: a retry, not a failure.
   */
  abstract createMembership: (input: {
    organizationId: string;
    userId: string;
    pendingAdmissionId: string;
    via: DeveloperAdmissionVia;
    seat: "MEMBER" | "DEVELOPER" | "EXTERNAL";
    pending: boolean;
    /** A pending row waits for a Lite Member seat only (admission-seat.ts). */
    waitsForLite?: boolean;
    /** Where a join request was made, for the Developer admission audit row. */
    origin?: "web" | "cli";
    /** A full seat taken back from the person's hold: its date, and the hold goes. */
    seatTakenAt?: Instant;
    /** The person who admitted them, when one did (an approved join request). */
    actorUserId?: string | null;
  }) => Promise<OrganizationAdmission>;

  /** The person's seat standing: one entry, or none where they are not a member. */
  abstract findSeatStandings: (input: {
    organizationId: string;
    userId: string;
  }) => Promise<MemberSeatStanding[]>;

  /** Writes or replaces the person's seat hold; the membership row is left as it stands. */
  abstract writeSeatHold: (input: { hold: SeatHold }) => Promise<void>;

  /**
   * Takes a held seat back: the membership's full seat dates from `since`, and the holds of
   * `holdUserIds` in the organization go.
   */
  abstract takeHeldSeat: (input: {
    organizationId: string;
    userId: string;
    since: Instant;
    holdUserIds: readonly string[];
  }) => Promise<void>;

  /** The people admission left waiting for a seat, longest waiting first. */
  abstract findWaitingMembers: (input: { organizationId: string }) => Promise<WaitingMember[]>;

  /** Every membership the person holds, with its organization's name and whether it is off. */
  abstract findMembershipStates: (input: { userId: string }) => Promise<
    {
      organizationId: string;
      organizationName: string;
      role: OrganizationUserRole;
      disabled: boolean;
    }[]
  >;

  /** Every membership row the person holds, disabled ones included. */
  abstract countMembershipsForUser: (input: { userId: string }) => Promise<number>;

  /** Answers the personal team ids it archived; project archives their projects on the fact. */
  abstract deleteMember: (input: DeleteMemberInput) => Promise<string[]>;

  abstract setMemberDisabled: (input: SetMemberDisabledInput) => Promise<void>;

  /** Answers false, writing nothing, when the person no longer waits. */
  abstract admitWaitingMember: (input: AdmitWaitingMemberInput) => Promise<boolean>;

  /**
   * Enabled full members, across organizations, still carrying the grant intent of an admission
   * from waiting: their grant or its completion failed after the enable. Oldest first, at most
   * `limit`.
   */
  abstract findUnfinishedSeatAdmissions: (input: {
    limit: number;
  }) => Promise<UnfinishedSeatAdmission[]>;

  /**
   * The personal teams a set of role-binding scopes reaches, by the name each
   * owner sees; empty when they reach only shared ground. Both TEAM and
   * PROJECT scopes resolve to the same private space.
   */
  abstract findPersonalTeamsInScopes: (params: {
    scopes: { scopeType: GrantScopeTier; scopeId: string }[];
  }) => Promise<{ name: string }[]>;

  /**
   * The teams an organization actually shares, which is every team except the
   * personal workspace each member gets to themselves.
   */
  abstract findSharedTeamIds: (params: { organizationId: string }) => Promise<string[]>;

  /** One member's team-scoped role bindings, restricted to the named teams. */
  abstract findTeamGrants: (params: {
    organizationId: string;
    userId: string;
    teamIds: string[];
  }) => Promise<{ scopeId: string; role: TeamUserRole; customRoleId: string | null }[]>;

  /**
   * The stored `permissions` value of each named custom role. A Json column,
   * so the caller decides what a row's shape means.
   */
  abstract findCustomRolePermissions: (params: {
    organizationId: string;
    customRoleIds: string[];
  }) => Promise<unknown[]>;

  abstract updateMemberRole: (input: UpdateMemberRoleInput) => Promise<UpdateMemberRoleResult>;

  abstract updateTeamMemberRole: (input: UpdateTeamMemberRoleInput) => Promise<void>;

  abstract getAuditLogs(
    filters: AuditLogFilters,
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }>;
}
