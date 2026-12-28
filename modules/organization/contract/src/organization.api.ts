import type { LedgerActor } from "@langwatch/authorization";
import type { AuthzAccessBreakdownOutput } from "@langwatch/authz-contract";
import { moduleApi } from "@langwatch/module";
import type {
  GuidedOnboardingRecord,
  OnboardingInitializeOrganizationInput,
  OrganizationInitialized,
} from "@langwatch/onboarding-contract";
import type { Instant } from "@langwatch/time";

import type { OrganizationAdmission } from "./admission-seat.ts";
import type {
  BanEmailDomainsActor,
  BannedEmailDomain,
  BannedEmailDomainOnListed,
} from "./banned-email-domains.ts";
import type {
  GroupDetail,
  GroupListItem,
  GroupMembershipView,
} from "./features/group/group.responses.ts";
import type {
  AddOrganizationGroupGrantInput,
  ApplyOrganizationGroupEditsInput,
  ChangeOrganizationGroupMemberInput,
  CreateOrganizationGroupInput,
  DeleteOrganizationGroupInput,
  GetOrganizationGroupInput,
  OrganizationGroup,
  OrganizationGroupGrant,
  OrganizationGroupDetails,
  OrganizationGroupPage,
  OrganizationGroupSummary,
  ListMemberOrganizationGroupsInput,
  ListOrganizationGroupsInput,
  RenameOrganizationGroupInput,
  RemoveOrganizationGroupGrantInput,
} from "./features/group/group.ts";
import type {
  HeldMemberships,
  MyAccessRequest,
  OpenSeatRequests,
  RecordRefusedSignInInput,
  RefusedSignInOutcome,
  CompleteSeatApprovalInput,
  RequestSeatAccessInput,
  SeatApprovalCompletion,
  SeatApprovalWithSeat,
  SeatRequestResolved,
  SeatRequestScope,
} from "./features/seat-request/seat-request.ts";
import type {
  TeamAccessContacts,
  TeamAccessRequestOutcome,
} from "./features/seat-request/team-access.ts";
import type { TeamWithProjects } from "./features/team/team.responses.ts";
import type {
  CreateOrganizationTeamWithMembersInput,
  CreateOrganizationTeamInput,
  AddOrganizationTeamMemberInput,
  GetOrganizationTeamByIdInput,
  GetOrganizationTeamBySlugForMemberInput,
  GetOrganizationTeamInput,
  GetOrganizationTeamWithMembersInput,
  ListOrganizationTeamAccessInput,
  ListOrganizationTeamsInput,
  ListOrganizationTeamsWithMembersInput,
  OrganizationTeam,
  OrganizationTeamPage,
  OrganizationTeamAccess,
  OrganizationTeamWithMembers,
  RemoveOrganizationTeamMemberInput,
  UpdateOrganizationTeamWithMembersInput,
} from "./features/team/team.ts";
import type { LimitCheckResult, LimitType } from "./license-limit-type.ts";
import type { OrganizationInviteFact, OrganizationOpsSnapshot } from "./organization-ops.ts";
import type {
  PendingInvitationForCaller,
  OrganizationOpenInviteRefs,
  PendingInvitationsByEmail,
  PendingInvitationsForCaller,
  InviteLanding,
  OrganizationDirectoryCounts,
  OrganizationInviteAccepted,
  OrganizationInviteCreated,
  OrganizationInviteExtended,
  OrganizationInviteResent,
  OrganizationListedInvite,
  OrganizationInvitedMemberIds,
  OrganizationPendingInviteApplied,
  OrganizationApiRemoveMemberInput,
  OrganizationHeldSeats,
  OrganizationMemberRemoved,
  OrganizationSeatRemovalPreview,
} from "./organization.responses.ts";
import type {
  Organization,
  CustomRole,
  OrganizationUser,
  OrganizationUserRole,
  ProjectRow,
  PricingModel,
  Team,
  TeamUser,
  User,
} from "./organization.rows.ts";
import type {
  OrganizationApiCreateInvitesInput,
  OrganizationApiInviteScope,
  OrganizationApiSeatCheckoutInput,
  OrganizationApiUpdateTeamMemberRoleInput,
  OrganizationSeatCheckoutRedirect,
} from "./organization.trpc-schemas.ts";
import type { OverseerAccessStatus, RequestOverseerAccessInput } from "./organization.trpc.ts";
import type {
  EnrichedAuditLog,
  GetOrganizationBillingProfileInput,
  GetOrganizationIdByTeamIdInput,
  GetOrganizationMembersInput,
  GetOldestTeamInput,
  OrganizationBillingProfile,
  OrganizationIntent,
  UpdateOrganizationSettingsInput,
  UpdateOrganizationSettingsResult,
  OrganizationJoinOrigin,
  OrganizationJoinSetting,
  SignInSecurityPolicy,
  SignUpVerdict,
  DocsPlaygroundPolicy,
} from "./organization.ts";
import type * as organizationModule from "./organization.ts";
import type {
  FindPersonalWorkspaceInput,
  EnsuredPersonalWorkspace,
  PersonalFeatures,
  PersonalWorkspaceInput,
  PersonalWorkspace,
  PersonalWorkspaceFeaturesInput,
  PersonalProjectLooks,
} from "./personal-workspace.ts";
import type {
  PlusAddressChange,
  PlusAddressDomainsActor,
  PlusAddressDomainsChanged,
  PlusAddressDomainsOverview,
} from "./plus-address-domains.ts";
import type { ScopeGraphOrganization } from "./scope-graph.ts";
import type { OrganizationSeatPeak } from "./seat-peak.ts";
import type {
  ChangeMemberRoleWithSeatInput,
  MemberRoleWithSeatResult,
  PendingSeatRoleChange,
  SeatRoleChangeOutcome,
} from "./seat-role-change.ts";
import type {
  SignUpCardDoor,
  SignUpReview,
  SignUpScreeningGatewayKeysCheck,
  SignUpScreeningRequest,
  SignUpScreeningResult,
} from "./sign-up-screening.ts";

export interface OrganizationCaller {
  readonly id: string;
  readonly name?: string | null;
  readonly email?: string | null;
  /** The key a management-API call arrived on: its holdings bound what the call may grant. */
  readonly apiKeyId?: string | null;
  /** The operator acting as this person, whom a recorded look names; null when nobody is. */
  readonly impersonatorId?: string | null;
}

/** When the PII price was accepted, epoch ms: for traces and checks alike, or checks only. */
export type PiiPriceAcceptances = Readonly<{
  organizationAcceptedAt: number | null;
  checksAcceptedAt: number | null;
  /** LangWatch staff set the date for checks, and no admin of the organization accepted it. */
  checksSetByStaff: boolean;
}>;

export type OrganizationRestMemberSummary = Readonly<{
  userId: string;
  organizationId: string;
  role: string;
  disabledAt: Instant | null;
  createdAt: Instant;
  updatedAt: Instant;
  user: { id: string; name: string | null; email: string | null };
}>;
export type OrganizationRestMemberTeamBinding = Readonly<{
  teamId: string;
  teamName: string;
  role: string;
  customRoleId: string | null;
  customRoleName: string | null;
}>;
/** One member after a role or disabled-status change, and the teams it left without an admin. */
export type OrganizationUpdatedMember = OrganizationRestMemberSummary &
  Readonly<{
    teams: OrganizationRestMemberTeamBinding[];
    teamsLeftWithoutAdmin: { id: string; name: string }[];
  }>;
/** One organization as an operator tells it apart from others with the same name. */
export type OrganizationOperatorSummary = Readonly<{
  id: string;
  name: string;
  slug: string;
  createdAt: Instant;
  memberCount: number;
  /** The addresses of the administrators who can still sign in. */
  administratorEmails: string[];
}>;

export type OrganizationProvisioningSummary = Readonly<{
  id: string;
  name: string;
  slug: string;
  createdAt: Instant;
}>;

type TeamWithProjectsAndMembers = Team & {
  projects: ProjectRow[];
  members: (TeamUser & { assignedRole?: CustomRole | null })[];
};

export type FullyLoadedOrganization = Organization & {
  members: OrganizationUser[];
  teams: TeamWithProjectsAndMembers[];
};

type TeamMemberWithTeam = TeamUser & {
  team: Team;
  assignedRole?: CustomRole | null;
};

type UserWithTeams = User & { teamMemberships: TeamMemberWithTeam[] };
type OrganizationMemberWithUser = OrganizationUser & { user: UserWithTeams };

export type OrganizationWithMembersAndTheirTeams = Organization & {
  members: OrganizationMemberWithUser[];
};

/**
 * An invitation naming an unassignable team/role: `strict` refuses the batch
 * (provisioning callers), `lenient` drops the assignment and carries on (the
 * invite form's historical behaviour). The transport picks, outside any schema.
 */
export type OrganizationInviteValidation = "strict" | "lenient";

/**
 * An organization's seats: full, lite and Developer (ADR-171), live invitations included.
 * `fullMembers` includes the seats held after a removal (seat-rotation.feature).
 */
export type OrganizationMemberSeats = Readonly<{
  fullMembers: number;
  liteMembers: number;
  developers: number;
}>;

/** Who held a seat in a window: the full-seat members now, and the people who left in it. */
export type OrganizationSeatOccupants = Readonly<{
  fullSeatHolderIds: readonly string[];
  departedIds: readonly string[];
}>;

/** One invitation batch as a transport asks for it, with the mode it chose. */
/**
 * The Turnstile token a browser door carried and the caller's resolved address: auth checks it
 * before an invitation is accepted or sent from the browser (ADR-211 v5).
 */
export type OrganizationHumanCheck = Readonly<{
  token: string | undefined;
  callerAddress: string | null;
}>;

/** `humanCheck` is the browser door's; a management-API key and server-side callers carry none. */
export type OrganizationApiCreateInvitationsInput = OrganizationApiCreateInvitesInput &
  Readonly<{ validation: OrganizationInviteValidation; humanCheck?: OrganizationHumanCheck }>;

/** One administrator, as a peer that must name them reads them. */
export interface OrganizationAdministrator {
  userId: string;
  name: string | null;
  email: string | null;
}

/** Main's `findWithAdmins`: the organization and every ADMIN membership, disabled or not. */
export interface OrganizationWithAdministrators {
  id: string;
  name: string;
  sentPlanLimitAlert: Instant | null;
  administrators: OrganizationAdministrator[];
}

export interface OrganizationIdPageInput {
  after?: string | undefined;
  limit?: number | undefined;
}

export interface OrganizationIdPage {
  ids: string[];
  next: string | null;
}

/** The page size fleet scans pass to `listAllIds`. */
export const ORGANIZATION_ID_PAGE_LIMIT = 500;

/**
 * What the install-wide usage report counts here (ADR-156, section 10): the
 * members, the single sign-on providers named (by name only), and when the
 * second member joined, the first being whoever installed it. Epoch ms.
 */
export interface OrganizationUsageCount {
  readonly members: number;
  readonly teams: number;
  readonly ssoProviders: string[];
  readonly secondMemberJoinedAt?: number;
}

/** One organization a person is an active member of, with the sign-up answers it stores. */
export interface SignUpMembership {
  organizationId: string;
  organizationName: string;
  role: OrganizationUserRole;
  signUpData: unknown;
  primaryIntent: OrganizationIntent | null;
}

/** An organization somebody made, who made it, and where they went next (D12). */
export interface OrganizationFounding {
  organizationId: string;
  /** The earliest member: the schema records no creator, and the creator joins in the same
   *  breath as the organization is made. */
  founderUserId: string;
  foundedAtMs: number;
  /** Every membership the founder took up from the window's start to `followUntilMs`,
   *  this one included. */
  founderMemberships: { organizationId: string; joinedAtMs: number }[];
}

export interface OrganizationApi {
  createAndAssign(
    input: Readonly<{
      orgName?: string;
      phoneNumber?: string;
      signUpData?: Record<string, unknown>;
      primaryIntent?: OrganizationIntent | null;
      userDisplayName?: string | null;
    }>,
    by: OrganizationCaller,
  ): Promise<{
    organization: { id: string; name: string };
    team: { id: string; slug: string; name: string };
    /** False while the founder's grants are still landing; a read hint follows when they do. */
    grantsConfirmed: boolean;
  }>;
  /**
   * Whether this address may create a new account on the installation
   * (`SIGN_UP_MODE`, `SIGN_UP_ALLOWED_DOMAINS`, the banned domains). One indexed read at least;
   * `hasAnyAccount` (the caller's read) lets the first account bootstrap an invite-only one.
   */
  checkSignUp(
    input: Readonly<{ email: string; hasAnyAccount: boolean; door?: SignUpCardDoor }>,
  ): Promise<SignUpVerdict>;
  /**
   * Puts a door's refusal on the person's sign-up card, for a door that asked `checkSignUp`
   * with no door because a later check could still let the sign-up in (ADR-228). Never throws.
   */
  recordSignUpRefusal(
    input: Readonly<{
      email: string;
      door: SignUpCardDoor;
      verdict: Extract<SignUpVerdict, { allowed: false }>;
    }>,
  ): Promise<void>;
  /**
   * Screens one sign-up at the last check before its door writes the account (ADR-223); a repeat
   * within 30 minutes returns the same verdict. `off` with `SIGN_UP_SCREENING=off`; `failed`
   * when it could not run, which never refuses.
   */
  screenSignUp(input: SignUpScreeningRequest): Promise<SignUpScreeningResult>;
  /**
   * Records the account a door wrote after its screening (ADR-223 decision 5), in the same step
   * as the write. Never throws: a link that fails is reported and the sign-up goes on.
   */
  linkSignUpScreening(input: Readonly<{ screeningId: string; userId: string }>): Promise<void>;
  /**
   * Records the account a door just wrote on its address's sign-up card (ADR-228), screened or
   * not, so erasing the account finds a refusal card. Never throws: a link that fails is reported.
   */
  linkSignUpAccount(input: Readonly<{ userId: string; email: string }>): Promise<void>;
  /** Each named account's latest screening, for the Ops users list; unscreened ones are absent. */
  findSignUpReviews(input: Readonly<{ userIds: readonly string[] }>): Promise<SignUpReview[]>;
  /**
   * Staff accepted the account's sign-up: every open review on it is cleared and recorded as an
   * accepted fact (ADR-223 decision 3). Answers how many reviews it cleared.
   */
  acceptSignUpReview(
    input: Readonly<{ userId: string; operatorId: string }>,
  ): Promise<{ accepted: number }>;
  /**
   * Whether a gated door holds the account (ADR-223 3): in enforce, or at a `runsCode` door with
   * the runner gate on; never with a paid seat, whose release enforce accepts; an unscreened one is
   * screened now. Never throws: a failed read is reported, `failClosed` holding in enforce only.
   */
  isUnderReview(
    input: Readonly<{ userId: string; failClosed?: boolean; runsCode?: boolean }>,
  ): Promise<boolean>;
  /**
   * Which of these accounts wait on sign-up review now (enforce only). Nobody is screened; a paid
   * seat that frees a waiting review records its accept. A failed read, a paid seat's too, is
   * reported and rejects, so the caller retries.
   */
  findHeldSignUps(input: Readonly<{ userIds: readonly string[] }>): Promise<string[]>;
  /**
   * Whether a key with no person behind it is held in this organization: while any member waits on
   * sign-up review (or, at a `runsCode` door, fails the runner gate), unscreened members screened
   * first, never in a paying organization. Never throws: a failed read answers as `isUnderReview`.
   */
  isOrganizationUnderReview(
    input: Readonly<{ organizationId: string; failClosed?: boolean; runsCode?: boolean }>,
  ): Promise<boolean>;
  /**
   * Whether the sign-up screening's two AI gateway keys are set and accepted by the gateway, for
   * the Ops checkup (ADR-223). Answers states only, never a key.
   */
  checkSignUpScreeningGatewayKeys(): Promise<SignUpScreeningGatewayKeysCheck>;
  /**
   * The invitation waiting for a caller who belongs to no organization yet, on an
   * installation where accounts are created by invitation. Only addresses the account
   * has proven count.
   */
  getPendingInvitation(by: OrganizationCaller): Promise<PendingInvitationForCaller>;
  /**
   * The oldest pending invitation on each address the caller has PROVEN, in any
   * organization (ADR-171 v6). Carries the invitation code, so verified addresses only.
   */
  listPendingInvitationsForCaller(by: OrganizationCaller): Promise<PendingInvitationsForCaller>;
  /**
   * Every pending invitation on one address, in any organization (main's operator read). An
   * operator-scope read: only the identity lookup, behind its own operator gate, asks it.
   */
  findPendingInvitationsByEmail(
    input: Readonly<{ email: string }>,
  ): Promise<PendingInvitationsByEmail>;
  /**
   * Every invitation on one address, in any organization, still open (pending, waiting for
   * approval or payment pending, and not expired); no code leaves. An operator-scope read.
   */
  findPendingInvitesForEmail(
    input: Readonly<{ email: string }>,
  ): Promise<OrganizationOpenInviteRefs>;
  deleteMember(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller | null,
  ): Promise<void>;
  /**
   * Removes a member; when their seat frees at once and a full seat fits, gives it to the person
   * waiting the caller named (seat-rotation.feature).
   */
  removeMember(
    input: OrganizationApiRemoveMemberInput,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberRemoved>;
  /** What removing this member does to their seat, and who waits for it: the remove dialog. */
  getSeatRemovalPreview(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<OrganizationSeatRemovalPreview>;
  /** The seats removed, disabled or demoted people still hold: the Users list's greyed rows. */
  listHeldSeats(input: Readonly<{ organizationId: string }>): Promise<OrganizationHeldSeats>;
  /**
   * Keeps the full seat of a member about to leave by a path that deletes the membership row
   * itself (directory offboarding), so leaving and coming back costs the same seat. Asked
   * before that path runs; nothing when the seat frees at once (seat-rotation.feature).
   */
  holdSeatOfDepartingMember(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<void>;
  /**
   * A person admitted back within their seat hold, by a path that writes the membership row
   * itself (directory provisioning), takes the held seat: its date stays and the hold goes.
   */
  takeBackHeldSeat(input: Readonly<{ organizationId: string; userId: string }>): Promise<void>;
  /**
   * Opens the seat request of an admission a caller wrote itself (directory provisioning) when a
   * full seat was asked for and Lite or held was given (seat-requests.feature). A repeat only
   * fills a missing request.
   */
  openSeatRequestForAdmission(
    input: Readonly<{ organizationId: string; userId: string; admission: OrganizationAdmission }>,
  ): Promise<void>;
  /**
   * Takes the organization's seat lease for a caller that writes a seat-holding row itself (a
   * directory admission): waits while another seat change holds it, then refuses
   * seat_change_busy. The holder renews it every `renewEveryMs` and releases it in a finally.
   */
  acquireSeatLease(
    input: Readonly<{ organizationId: string }>,
  ): Promise<Readonly<{ holder: string; renewEveryMs: number }>>;
  /**
   * Pushes this holder's lease expiry out again; false when the lease is no longer this
   * holder's, so a caller about to write a seat-holding row must not write it.
   */
  renewSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<boolean>;
  /** Drops this holder's seat lease, and only its own. */
  releaseSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<void>;
  setMemberDisabled(
    input: Readonly<{ organizationId: string; userId: string; disabled: boolean }>,
    by: OrganizationCaller | null,
  ): Promise<void>;
  /**
   * Refuses when taking this member out would leave the organization with no
   * administrator who can sign in. Asked by a caller that writes the
   * membership row itself — a directory deprovision — before it does.
   */
  assertRemovalKeepsAnAdministrator(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<void>;
  getAllForUser(
    input: Readonly<{ isDemo: boolean; demoProjectUserId: string; demoProjectId: string }>,
    by: OrganizationCaller,
  ): Promise<FullyLoadedOrganization[]>;
  /**
   * The guided-onboarding record the organization carries, in the column the
   * organization owns. An organization nobody has onboarded reads as the
   * empty state with no variant; an unknown one refuses by name.
   */
  readGuidedOnboardingState(input: { organizationId: string }): Promise<GuidedOnboardingRecord>;
  /**
   * How colleagues on a matching domain get in, in the columns the
   * organization owns; identity's join ledger reads and writes it here.
   */
  getJoinSetting(input: { organizationId: string }): Promise<OrganizationJoinSetting>;
  saveJoinSetting(input: {
    organizationId: string;
    setting: OrganizationJoinSetting;
  }): Promise<void>;
  /** The CLI/device session ceiling in days; zero or an unknown organization is unbounded. */
  getSessionPolicy(input: { organizationId: string }): Promise<{ maxSessionDurationDays: number }>;
  saveSessionPolicy(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<void>;
  /**
   * This organization's sign-in security rules (GAC-09, GAC-10).
   * Throws OrganizationNotFoundError.
   */
  getSignInSecurityPolicy(input: { organizationId: string }): Promise<SignInSecurityPolicy>;
  updateSignInSecurityPolicy(input: {
    organizationId: string;
    policy: SignInSecurityPolicy;
  }): Promise<void>;
  /**
   * The rules of the organizations this person belongs to and is not
   * disabled in; read on every session.
   */
  findSignInSecurityPoliciesForUser(input: { userId: string }): Promise<SignInSecurityPolicy[]>;
  /**
   * Cross-tenant by design: every organization that set any rule, for an
   * address resolving to nobody and the session path's early-out.
   */
  findConfiguredSignInSecurityPolicies(): Promise<SignInSecurityPolicy[]>;
  /**
   * Whether members may connect the docs playground (ADR-185); api-key asks at mint and on every
   * docs session key it authenticates. An unknown organization reads as off.
   */
  getDocsPlaygroundPolicy(input: { organizationId: string }): Promise<DocsPlaygroundPolicy>;
  /** Turning it off records a fact on which api-key revokes the organisation's live docs keys. */
  saveDocsPlaygroundPolicy(input: {
    organizationId: string;
    docsPlaygroundSessionsEnabled: boolean;
    changedByUserId?: string | null;
  }): Promise<void>;
  /**
   * The organization's pricing model and currency, for workers deciding on its behalf. A system
   * read: no caller. An unknown organization has no model and the schema's default currency.
   */
  getPricing(
    input: Readonly<{ organizationId: string }>,
  ): Promise<{ pricingModel: PricingModel | null; currency: "USD" | "EUR" }>;
  /**
   * The per-file dataset limit an operator set for the organization, in bytes. A system read:
   * no caller. Null when none is set, and for an unknown organization.
   */
  getDatasetLimits(
    input: Readonly<{ organizationId: string }>,
  ): Promise<{ attachmentMaxBytes: number | null }>;
  /** Whether the organization switched Instant Evals on itself; instant-eval's gate reads it. */
  isInstantEvalsOptedIn(input: { organizationId: string }): Promise<boolean>;
  /** The organization's own Instant Evals consent; a second call keeps the first record. */
  recordInstantEvalsOptIn(input: { organizationId: string; userId: string }): Promise<void>;
  /** An admin's withdrawal of that consent from Settings; a later switch-on records anew. */
  clearInstantEvalsOptIn(input: { organizationId: string }): Promise<void>;
  /** Whether an organization admin accepted the PII Redaction Model's price (ADR-201). */
  isPiiRedactionModelAccepted(input: { organizationId: string }): Promise<boolean>;
  /** An admin's acceptance of that price (ADR-201); a second call keeps the first record. */
  recordPiiRedactionModelAcceptance(input: {
    organizationId: string;
    userId: string;
  }): Promise<void>;
  /** When the PII price was accepted, epoch ms: for the whole organization, for checks only. */
  getPiiPriceAcceptances(input: { organizationId: string }): Promise<PiiPriceAcceptances>;
  /**
   * An admin's acceptance of the PII price for checks only; the first admin's is kept. Over a
   * charge staff set it adds the admin and keeps the date.
   */
  recordPiiChecksPriceAcceptance(input: { organizationId: string; userId: string }): Promise<void>;
  /** Charges PII checks from now on LangWatch's word, naming no user; an earlier date is kept. */
  recordPiiChecksStaffCharge(input: { organizationId: string }): Promise<void>;
  /** Takes a charge staff set away, with its date, unless an admin accepted either price. */
  withdrawPiiChecksStaffCharge(input: { organizationId: string }): Promise<void>;
  /** Replaces the record, leaving every other sign-up answer where it is. */
  writeGuidedOnboardingState(input: {
    organizationId: string;
    record: GuidedOnboardingRecord;
  }): Promise<GuidedOnboardingRecord>;
  /** `by` is the member saving it, or nothing for an organization key with no member. */
  updateSettings(
    input: UpdateOrganizationSettingsInput,
    by: Readonly<{ id: string }> | null,
  ): Promise<UpdateOrganizationSettingsResult>;
  getSettings(input: { organizationId: string }): Promise<organizationModule.OrganizationSettings>;
  listTeams(input: ListOrganizationTeamsInput): Promise<OrganizationTeamPage>;
  listMembers(input: {
    organizationId: string;
    includeDisabled?: boolean;
    offset?: number;
    limit?: number;
  }): Promise<{ members: OrganizationRestMemberSummary[]; totalCount: number }>;
  getMember(input: {
    organizationId: string;
    userId: string;
  }): Promise<OrganizationRestMemberSummary & { teams: OrganizationRestMemberTeamBinding[] }>;
  /** Changes exactly one of a member's role or disabled status, and reads the member back. */
  updateMember(
    input: Readonly<{
      organizationId: string;
      userId: string;
      role?: OrganizationUserRole;
      disabled?: boolean;
    }>,
    by: OrganizationCaller | null,
  ): Promise<OrganizationUpdatedMember>;
  createForProvisioning(input: { name: string; slug?: string }): Promise<{
    organization: { id: string; name: string };
    team: { id: string; slug: string; name: string };
  }>;
  listProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]>;
  /** The install's hidden system organization, created with its one team on first ask; no fact. */
  ensureSystemOrganization(): Promise<{ id: string }>;
  findProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary | null>;
  /** The self-hosted provisioning door's read: one organization's summary, or `not_found`. */
  getProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary>;
  deleteProvisionedOrganization(input: { organizationId: string }): Promise<void>;
  /** Every organization an operator marked as a self-hosted licence customer. */
  findSelfHostedCustomers(): Promise<{ organizationId: string; organizationName: string }[]>;
  /** Organizations founded in [fromMs, toMs], each with its founder and the founder's
   *  memberships up to `followUntilMs` (D12's sign-up health). */
  findFoundedBetween(input: {
    fromMs: number;
    toMs: number;
    followUntilMs: number;
  }): Promise<OrganizationFounding[]>;
  /** The person's active memberships, oldest organization first: nurturing's accept replay. */
  findSignUpMemberships(input: Readonly<{ userId: string }>): Promise<SignUpMembership[]>;
  /**
   * The organization's longest-standing member, the person a customer's CRM traits are
   * written through, with its name; empty where it has no member.
   */
  findRepresentatives(input: {
    organizationId: string;
  }): Promise<{ userId: string; organizationName: string }[]>;
  /** The authorization feature's per-member access breakdown, organization's own door onto it. */
  getMemberAccessBreakdown(
    input: Readonly<{
      organizationId: string;
      userId: string;
      userName: string | null;
      userEmail: string | null;
    }>,
  ): Promise<AuthzAccessBreakdownOutput>;
  /**
   * Admits somebody on the seat the licence leaves free (ADR-129, ADR-171, admission-seat.ts).
   * A MEMBER's grant lands now or resumes on SSO arrival; a DEVELOPER or Lite row is the whole
   * admission, held `pending` when no seat is free. `"already-present"` answers a retry.
   */
  createMembership(
    input: Readonly<{
      organizationId: string;
      userId: string;
      admittedBy?: Readonly<{ actor: LedgerActor; commandId: string }>;
      /** The seat the admitting caller decided (ADR-171 v6); absent is the joiner seat. */
      seat?: "MEMBER" | "DEVELOPER";
      /** Where a join request was made, written on the Developer admission audit row. */
      origin?: OrganizationJoinOrigin;
    }>,
  ): Promise<OrganizationAdmission>;
  /**
   * After an identity provider refused a sign-in tied to an address: `seat_limit` when an
   * arrival would be held pending (a seat request is opened, flagged refused), else records a
   * refusal notice.
   */
  recordRefusedSignIn(input: RecordRefusedSignInInput): Promise<RefusedSignInOutcome>;
  /** The organization's open seat requests and how a seat is approved for it (ruling R6). */
  listOpenSeatRequests(input: Readonly<{ organizationId: string }>): Promise<OpenSeatRequests>;
  /** Gives the person the full seat they asked for; refuses `member_seat_limit_reached`. */
  approveSeatRequest(input: SeatRequestScope, by: OrganizationCaller): Promise<SeatRequestResolved>;
  /**
   * Approve, buying the one full seat it needs where the organization pays per seat in Stripe;
   * answers the Stripe page when Stripe needs the customer first.
   */
  approveSeatRequestWithSeat(
    input: SeatRequestScope,
    by: OrganizationCaller,
  ): Promise<SeatApprovalWithSeat>;
  /** After the Stripe page: approves once the seat is paid; `waiting` while it is still open. */
  completeSeatApproval(
    input: CompleteSeatApprovalInput,
    by: OrganizationCaller,
  ): Promise<SeatApprovalCompletion>;
  /**
   * A member refused for want of a full seat asks for one; an open request answers as it is.
   * Refuses `seat_request_full_member` when the caller holds a full seat already, and
   * `seat_request_no_email` when their account has no email address.
   */
  requestSeatAccess(
    input: RequestSeatAccessInput,
    by: OrganizationCaller,
  ): Promise<MyAccessRequest>;
  /** The caller's own latest seat request in the organization. */
  getMyAccessRequest(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<MyAccessRequest>;
  /** Closes the request; the membership stays as it is. */
  declineSeatRequest(input: SeatRequestScope, by: OrganizationCaller): Promise<SeatRequestResolved>;
  /** Whether this person holds an open seat request in the organization. */
  isSeatRequested(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean>;
  /** The caller's memberships they cannot use, with whom to contact (ruling R2). */
  getHeldMemberships(by: OrganizationCaller): Promise<HeldMemberships>;
  /** Whom a member with no team asks: the support contact, then the active administrators. */
  getTeamAccessContacts(input: Readonly<{ organizationId: string }>): Promise<TeamAccessContacts>;
  /**
   * Tells the administrators the caller waits for a team, mailed once a day at most. A project
   * slug names the project link the caller could not open.
   */
  requestTeamAccess(
    input: Readonly<{ organizationId: string; projectSlug?: string }>,
    by: OrganizationCaller,
  ): Promise<TeamAccessRequestOutcome>;
  /** Whether the organization's admins have overseer access, or who asked for it and when. */
  getOverseerAccess(input: Readonly<{ organizationId: string }>): Promise<OverseerAccessStatus>;
  /**
   * Stores the organization's one request for overseer access and tells LangWatch staff. It never
   * turns access on; a repeat, or an ask while access is on, answers where things stand.
   */
  requestOverseerAccess(
    input: RequestOverseerAccessInput,
    by: OrganizationCaller,
  ): Promise<OverseerAccessStatus>;
  isMember(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean>;
  memberOrganizationIds(
    input: Readonly<{ userId: string; organizationIds: string[] }>,
  ): Promise<string[]>;
  /**
   * Every organization this person belongs to. Asked by a peer deciding something about the person
   * rather than about a listed organization.
   */
  organizationIdsForMember(
    input: Readonly<{ userId: string; activeOnly?: boolean }>,
  ): Promise<string[]>;
  /** The organization an email domain is claimed by for SSO, or null when none claims it. */
  findBySsoDomain(
    input: Readonly<{ domain: string }>,
  ): Promise<{ id: string; name: string; ssoProvider: string | null } | null>;
  /** How many organizations this person has a membership row in, disabled ones included. */
  countMembershipsForUser(input: Readonly<{ userId: string }>): Promise<number>;
  /** Whether an active member confirmed their address: an ownerless key's email check (ADR-220). */
  holdsConfirmedMember(input: Readonly<{ organizationId: string }>): Promise<boolean>;
  getOrganizationMembers(input: GetOrganizationMembersInput): Promise<string[]>;
  getOldestTeamId(input: GetOldestTeamInput): Promise<string>;
  /** Throws `organization_not_found_for_team` when no organization owns the team. */
  getOrganizationIdByTeamId(input: GetOrganizationIdByTeamIdInput): Promise<string>;
  findOrganizationWithMembers(
    input: Readonly<{ organizationId: string; includeDeactivated: boolean }>,
    by: OrganizationCaller,
  ): Promise<OrganizationWithMembersAndTheirTeams | null>;
  findMemberById(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberWithUser | null>;
  getAllMembers(input: Readonly<{ organizationId: string }>): Promise<User[]>;
  /** Every member row, disabled and deactivated included: governance's identity match reads it. */
  findMembersIncludingDeactivated(input: Readonly<{ organizationId: string }>): Promise<User[]>;
  /** Every member's department, name and disabledAt (main `department.service.ts:112-119`). */
  findMembersWithDepartments(input: { organizationId: string }): Promise<
    {
      userId: string;
      departmentId: string | null;
      disabledAt: Instant | null;
      user: { name: string | null; email: string | null };
    }[]
  >;
  /**
   * Points one member at a department (or clears it), then has governance date the link; false
   * when no such member (main `department.service.ts:229-282`).
   */
  assignMemberDepartment(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<boolean>;
  /** Each named member's department column (main `directoryDepartmentSync.service.ts:207-210`). */
  findMemberDepartments(input: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<{ userId: string; departmentId: string | null }[]>;
  /** The organization's teams the member belongs to (main `aiToolEntry.service.ts:1278`). */
  findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]>;
  /** Every team with its department (main `department.service.ts:121-125`). */
  findTeamsWithDepartments(input: {
    organizationId: string;
  }): Promise<{ id: string; name: string; departmentId: string | null }[]>;
  /**
   * Points one team at a department, or clears it; false when no such team (main
   * `department.service.ts:320-330`).
   */
  assignTeamDepartment(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<boolean>;
  /** The organization's members and which of them an invitation brought; explains, never grants. */
  getInvitedMemberIds(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationInvitedMemberIds>;
  /**
   * Every administrator who can still sign in, with what to call them. Asked
   * by a peer choosing somebody for a decision of an administrator's weight —
   * a way back in, today — which an id on its own cannot be made.
   */
  findAdministrators(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationAdministrator[]>;
  findUserOrgRoleByTeamId(
    input: Readonly<{ userId: string; teamId: string }>,
  ): Promise<OrganizationUserRole | null>;
  findPrimaryIntent(organizationId: string): Promise<OrganizationIntent | null>;
  ensurePersonalWorkspace(input: PersonalWorkspaceInput): Promise<EnsuredPersonalWorkspace>;
  ensurePersonalWorkspace(
    input: Omit<PersonalWorkspaceInput, "userId">,
    by: OrganizationCaller,
  ): Promise<EnsuredPersonalWorkspace>;
  /** Throws `TeamNotFoundError` when the caller has no personal workspace in this organization. */
  getPersonalWorkspace(input: FindPersonalWorkspaceInput): Promise<PersonalWorkspace>;
  getPersonalWorkspace(
    input: Omit<FindPersonalWorkspaceInput, "userId">,
    by: OrganizationCaller,
  ): Promise<PersonalWorkspace>;
  updateTeamMemberRole(
    input: Readonly<{ teamId: string; userId: string; role: string; customRoleId?: string }>,
    by: OrganizationCaller,
  ): Promise<void>;
  changeMemberRole(
    input: Readonly<{
      organizationId: string;
      userId: string;
      role: OrganizationUserRole;
      teamRoleUpdates?: { teamId: string; userId: string; role: string; customRoleId?: string }[];
      planUser?: { id: string; name?: string | null; email?: string | null };
    }>,
    by: OrganizationCaller | null,
  ): Promise<{ teamsLeftWithoutAdmin: { id: string; name: string }[] }>;
  /**
   * A role change that needs one more full seat: refused by name before any charge when the
   * change itself is refused, then the seat is bought and the role written
   * (role-change-seat.feature).
   */
  changeMemberRoleWithSeat(
    input: Readonly<ChangeMemberRoleWithSeatInput>,
    by: OrganizationCaller,
  ): Promise<MemberRoleWithSeatResult>;
  /** Applies a change waiting on its seat payment once that is paid; idempotent. */
  completeSeatRoleChange(
    input: Readonly<{ organizationId: string; changeId: string }>,
  ): Promise<SeatRoleChangeOutcome>;
  /** The member's latest change waiting on a seat payment, or null. */
  pendingSeatRoleChange(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<PendingSeatRoleChange>;
  /** Keeps a seat role change the offer refused for two live subscriptions, for its admin. */
  recordBlockedRoleChange(
    input: Readonly<{ organizationId: string; userId: string; role: OrganizationUserRole }>,
    by: OrganizationCaller,
  ): Promise<{ recorded: boolean }>;
  getAuditLogs(
    input: Readonly<{
      organizationId: string;
      projectId?: string;
      userId?: string;
      pageOffset: number;
      pageSize: number;
      action?: string;
      startDate?: number;
      endDate?: number;
      targetKind?: string;
      targetId?: string;
    }>,
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }>;
  getBillingProfile(input: GetOrganizationBillingProfileInput): Promise<OrganizationBillingProfile>;
  /** Main's `findWithAdmins`, for the usage-limit mails; throws `OrganizationNotFoundError`. */
  getWithAdministrators(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationWithAdministrators>;
  /** The support contact set in settings, else the longest-seated enabled administrator's email. */
  findSupportContact(input: Readonly<{ organizationId: string }>): Promise<string | null>;
  getTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam>;
  /** Main `personal-team-scope.ts:78-81`: the personal teams among the ids, archived too. */
  findPersonalTeamOwners(
    input: Readonly<{ organizationId: string; teamIds: readonly string[] }>,
  ): Promise<{ teamId: string; ownerUserId: string | null }[]>;
  createTeam(input: CreateOrganizationTeamInput): Promise<OrganizationTeam>;
  addTeamMember(input: AddOrganizationTeamMemberInput): Promise<void>;
  getTeamById(input: GetOrganizationTeamByIdInput): Promise<OrganizationTeam>;
  getTeamBySlugForMember(
    input: Omit<GetOrganizationTeamBySlugForMemberInput, "userId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam>;
  getTeamWithMembers(
    input: Omit<GetOrganizationTeamWithMembersInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamWithMembers>;
  listTeamsWithMembers(
    input: Omit<ListOrganizationTeamsWithMembersInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamWithMembers[]>;
  listTeamAccess(input: ListOrganizationTeamAccessInput): Promise<OrganizationTeamAccess[]>;
  createTeamWithMembers(
    input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam>;
  updateTeamWithMembers(
    input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void>;
  archiveTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam>;
  removeTeamMember(
    input: Omit<RemoveOrganizationTeamMemberInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void>;
  listGroups(input: ListOrganizationGroupsInput): Promise<OrganizationGroupPage>;
  getGroup(input: GetOrganizationGroupInput): Promise<OrganizationGroupDetails>;
  listGroupsForMember(
    input: ListMemberOrganizationGroupsInput,
  ): Promise<OrganizationGroupSummary[]>;
  /** Only the ids of a member's groups: one membership read, no access grants. */
  listGroupIdsForMember(input: ListMemberOrganizationGroupsInput): Promise<string[]>;
  createGroup(
    input: Omit<CreateOrganizationGroupInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroup>;
  renameGroup(input: RenameOrganizationGroupInput): Promise<OrganizationGroup>;
  deleteGroup(
    input: Omit<DeleteOrganizationGroupInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void>;
  addGroupMember(input: ChangeOrganizationGroupMemberInput, by: OrganizationCaller): Promise<void>;
  removeGroupMember(input: ChangeOrganizationGroupMemberInput): Promise<void>;
  listGroupBindings(input: GetOrganizationGroupInput): Promise<OrganizationGroupGrant[]>;
  addGroupGrant(
    input: Omit<AddOrganizationGroupGrantInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroupGrant>;
  removeGroupGrant(
    input: Omit<RemoveOrganizationGroupGrantInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void>;
  applyGroupEdits(
    input: Omit<ApplyOrganizationGroupEditsInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void>;
  resolveBindingScopeNames(
    input: Readonly<{ organizationId: string; bindings: readonly OrganizationGroupGrant[] }>,
  ): Promise<ReadonlyMap<string, string>>;
  getPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;
  enableAllPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;
  disableAllPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;

  // -- the doors ------------------------------------------------------------
  //
  // What each tRPC namespace calls once its transport has stated access. The
  // orchestration here - redaction, the invitation ceremony, the seat and plan
  // guards - used to live in the transport, untestable without a router.

  /** Every organization the caller can reach, redacted for them. */
  listVisibleOrganizations(
    input: Readonly<{ isDemo: boolean }>,
    by: OrganizationCaller,
  ): Promise<FullyLoadedOrganization[]>;
  /** The caller's scope graph, narrowed; the tRPC host versions it. */
  getScopeGraph(by: OrganizationCaller): Promise<ScopeGraphOrganization[]>;
  /** One organization with its members, addresses redacted for a non-administrator. */
  getOrganizationWithMembersForPicker(
    input: Readonly<{ organizationId: string; includeDeactivated: boolean }>,
    by: OrganizationCaller,
  ): Promise<OrganizationWithMembersAndTheirTeams>;
  /** The Directory's tab badges: how many of each, never the lists. */
  getDirectoryCounts(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationDirectoryCounts>;
  /** One member's full record, refused by name where there is none. */
  getMemberOrRefuse(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberWithUser>;

  createInvitations(
    input: OrganizationApiCreateInvitationsInput,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteCreated[]>;
  revokeInvitation(input: OrganizationApiInviteScope): Promise<void>;
  resendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteResent>;
  /** A fresh expiry on the same code, and nothing mailed: the link already sent works again. */
  extendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteExtended>;
  listPendingInvitations(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationListedInvite[]>;
  acceptInvitation(
    input: Readonly<{ inviteCode: string; humanCheck: OrganizationHumanCheck }>,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteAccepted>;
  /**
   * The invitation behind a code, for whoever holds it. Missing and revoked both throw
   * `InviteNotFoundError`, so a guessed code learns nothing; expired throws `InviteExpiredError`.
   */
  getInviteLanding(input: Readonly<{ inviteCode: string }>): Promise<InviteLanding>;
  /** Tells an expired invitation's admins somebody is waiting; mints nothing (D11). */
  requestFreshInvite(input: Readonly<{ inviteCode: string }>): Promise<void>;
  /**
   * Applies the PENDING invitation this address already holds here, for a
   * caller that never saw an invitation code. Its role and team assignments
   * replace a default membership entirely.
   */
  applyPendingInvite(
    input: Readonly<{ userId: string; organizationId: string; email: string }>,
  ): Promise<OrganizationPendingInviteApplied>;
  /**
   * Refuses, writing nothing, invitations to an address that is already a member
   * (`already_organization_member`) or that would confer more than `by` holds: the check
   * {@link createPaymentPendingInvites} makes, for a caller that must ask before its own write.
   */
  checkInvitesWithinCaller(
    input: Readonly<{
      organizationId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void>;
  /**
   * Bounds the invitations by `by`, opens billing's seat checkout, then holds them payment
   * pending against the subscription it opened (C2 A, Round 50). Refuses
   * `grant_exceeds_caller_permissions` before any checkout opens.
   */
  createSeatCheckoutWithInvites(
    input: OrganizationApiSeatCheckoutInput,
    by: OrganizationCaller,
  ): Promise<OrganizationSeatCheckoutRedirect>;
  /**
   * Holds a seat checkout's invitations until it is paid, as main's billing did; an address
   * that already holds an open invitation here is skipped. `by` is who invited: nobody is
   * invited to more than they hold (checked before storing; acceptance after payment is `system`).
   */
  createPaymentPendingInvites(
    input: Readonly<{
      organizationId: string;
      subscriptionId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void>;
  /**
   * The seats an organization holds: full and lite members, live invitations
   * included, disabled memberships excluded. The one count a licence and a plan read.
   */
  countMemberSeats(input: Readonly<{ organizationId: string }>): Promise<OrganizationMemberSeats>;
  /**
   * The people who held a seat since `since`: today's full-seat members, and everyone
   * removed or disabled since then. Read by the Ops seat sharing check.
   */
  findSeatOccupantsSince(
    input: Readonly<{ organizationId: string; since: number }>,
  ): Promise<OrganizationSeatOccupants>;
  /**
   * The most full and Lite Member seats held at once in each month, beside the plan's caps
   * (ADR-002). For our own team on the ops console; `counted: false` until counting opened.
   */
  getSeatPeak(input: Readonly<{ organizationId: string }>): Promise<OrganizationSeatPeak>;
  /** Every email domain a platform operator banned from signing up, newest first (ADR-218). */
  findBannedEmailDomains(): Promise<BannedEmailDomain[]>;
  /** Which of these stored domain names are banned now: one indexed read, no operator lookup. */
  findListedBannedEmailDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]>;
  /**
   * Bans 1 to 25 domains from signing up; each bans its subdomains too. By default all or none;
   * `onListed: "skip"` leaves a listed domain as it is and answers only the rows it wrote.
   * @throws {BannedEmailDomainInvalidError} for a name that is not a domain
   * @throws {BannedEmailDomainBareSuffixError} for one label or a common public suffix (`co.uk`)
   * @throws {BannedEmailDomainMailProviderError} for a consumer mail provider like `gmail.com`
   * @throws {BannedEmailDomainDuplicateError} for a domain already banned, unless skipped
   */
  banEmailDomains(
    input: Readonly<{
      domains: readonly string[];
      reason: string | null;
      by: BanEmailDomainsActor;
      onListed?: BannedEmailDomainOnListed;
    }>,
  ): Promise<BannedEmailDomain[]>;
  /**
   * Lets a banned domain sign up again; never reached by an agent (ADR-218, decision 6).
   * @throws {BannedEmailDomainNotFoundError} when the domain is not banned
   */
  unbanEmailDomain(input: Readonly<{ domain: string }>): Promise<void>;
  /** The domains that allow plus-addressed sign-ups, newest first, and whether the rule applies. */
  findPlusAddressDomains(): Promise<PlusAddressDomainsOverview>;
  /** Which of these stored domain names are on the allowlist now: one indexed read. */
  findListedPlusAddressDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]>;
  /**
   * Allows or removes 1 to 25 domains (ADR-221). An operator's signed change claims its nonce
   * once, then is all or none; an agent's skips a domain already in that state and names it.
   * @throws {PlusAddressDomainDecisionUsedError} when the operator's nonce was already claimed
   * @throws {PlusAddressDomainInvalidError} and the other name refusals, before anything is written
   * @throws {PlusAddressDomainDuplicateError} or {PlusAddressDomainNotFoundError} for an operator
   */
  changePlusAddressDomains(
    input: Readonly<{
      change: PlusAddressChange;
      domains: readonly string[];
      reason: string | null;
      by: PlusAddressDomainsActor;
    }>,
  ): Promise<PlusAddressDomainsChanged>;
  /** Whether one more of a limited resource fits the organization's plan, for this caller. */
  checkLimit(
    input: Readonly<{ organizationId: string; limitType: LimitType }>,
    by: OrganizationCaller,
  ): Promise<LimitCheckResult>;
  /** Every enforced limit at once, keyed by limit type. */
  checkAllLimits(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<Record<LimitType, LimitCheckResult>>;
  /** A client pre-check refused somebody: re-checked, so a fabricated report raises nothing. */
  reportLimitBlocked(
    input: Readonly<{ organizationId: string; limitType: LimitType }>,
    by: OrganizationCaller,
  ): Promise<void>;

  /** One team-role change, with the personal-team, plan and seat guards. */
  changeTeamMemberRole(
    input: OrganizationApiUpdateTeamMemberRoleInput,
    by: OrganizationCaller,
  ): Promise<void>;
  /** The audit trail, once the plan and the project filter have been cleared. */
  readAuditLogs(
    input: Readonly<{
      organizationId: string;
      projectId?: string;
      userId?: string;
      pageOffset: number;
      pageSize: number;
      action?: string;
      startDate?: number;
      endDate?: number;
      targetKind?: string;
      targetId?: string;
    }>,
    by: OrganizationCaller,
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }>;

  /** Who looked inside the caller's own personal project (ADR-272); refused to anyone else. */
  getPersonalProjectLooks(
    input: Readonly<{ organizationId: string; projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalProjectLooks>;

  listTeamsWithProjects(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<TeamWithProjects[]>;
  listTeamAccessMatrix(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamAccess[]>;
  getTeamWithProjects(
    input: Readonly<{ organizationId: string; slug: string }>,
    by: OrganizationCaller,
  ): Promise<TeamWithProjects>;
  updateTeamMembers(
    input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void>;
  createTeamWithGatedMembers(
    input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam>;
  archiveTeamById(input: Readonly<{ teamId: string }>): Promise<void>;
  removeTeamMemberById(
    input: Readonly<{ teamId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<void>;

  listGroupsWithScopeNames(input: Readonly<{ organizationId: string }>): Promise<GroupListItem[]>;
  getGroupWithScopeNames(input: GetOrganizationGroupInput): Promise<GroupDetail>;
  createLicensedGroup(
    input: Omit<CreateOrganizationGroupInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroup>;
  listMemberGroupsWithScopeNames(
    input: ListMemberOrganizationGroupsInput,
  ): Promise<GroupMembershipView[]>;

  initializeOrganization(
    input: OnboardingInitializeOrganizationInput,
    by: OrganizationCaller,
  ): Promise<Omit<OrganizationInitialized, "projectSlug">>;
  recordIntegrationMethod(input: Readonly<{ userId: string; selection: string }>): void;

  readPersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;
  enablePersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;
  disablePersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: { organizationIds: readonly string[] }): Promise<OrganizationUsageCount>;
  /**
   * Organization ids on this install ordered by id, a page at a time for
   * fleet-wide scans. No limit reads them all; `next` is null on the last page.
   */
  listAllIds(input?: OrganizationIdPageInput): Promise<OrganizationIdPage>;
  /** Organizations whose name, slug or id holds the query; system organizations left out. */
  searchForOperators(
    input: Readonly<{ query: string; limit: number }>,
  ): Promise<OrganizationOperatorSummary[]>;
  /** The same summaries for these ids; an id with no organization is left out. */
  findForOperators(
    input: Readonly<{ organizationIds: readonly string[] }>,
  ): Promise<OrganizationOperatorSummary[]>;
  /**
   * One organization for a staff investigation: ids, counts and its creation time, never a name,
   * slug or address (ADR-202, ops functions). Throws `OrganizationNotFoundError`.
   */
  getOpsSnapshot(input: Readonly<{ organizationId: string }>): Promise<OrganizationOpsSnapshot>;
  /**
   * Every invitation of one organization, whatever its status, newest first, as ids, flags and
   * times: never an address, a code or a link (ADR-202, ops functions). Empty when none.
   */
  findInviteFacts(input: Readonly<{ organizationId: string }>): Promise<OrganizationInviteFact[]>;
}

export const OrganizationApi = moduleApi<OrganizationApi>()("organization");
