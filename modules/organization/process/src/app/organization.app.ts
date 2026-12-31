import { type LedgerActor, SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  AuthzApi,
  type AuthzListTeamMemberBindingsInput,
  type AuthzTeamMemberBinding,
  type AuthzAccessBreakdownOutput,
  type AuthzGrantCaller,
} from "@langwatch/authz-contract";
import { BillingApi, type SeatPurchasePurpose } from "@langwatch/enterprise-billing-contract";
import { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EventingCommandSender, ProcessStore } from "@langwatch/eventing";
import { IdentityApi } from "@langwatch/identity-contract";
import { generate } from "@langwatch/ksuid";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type {
  GuidedOnboardingRecord,
  OnboardingInitializeOrganizationInput,
  OrganizationInitialized,
} from "@langwatch/onboarding-contract";
/**
 * The organization feature's application: what its four tRPC doors (`organization.*`, `team.*`,
 * `group.*`, the personal-workspace nav predicate) call. What lives here is cross-door shared
 * logic; most operations are the services' own, via {@link organizations}.
 */
import {
  AuditTrailDeniedError,
  isOrganizationApiCustomRole,
  LiteMemberViewerOnlyError,
  OrganizationNotFoundError,
  OrganizationApi,
  type OrganizationIdPage,
  type OrganizationOperatorSummary,
  type OrganizationIdPageInput,
  type OrganizationOpsSnapshot,
  type OrganizationInviteFact,
  type OrganizationUsageCount,
  type OrganizationApiCreateInvitationsInput,
  type OrganizationHumanCheck,
  type OrganizationInviteCreated,
  type OrganizationApiInviteScope,
  type OrganizationInviteExtended,
  type OrganizationInviteResent,
  type OrganizationListedInvite,
  type InviteLanding,
  type OrganizationInviteAccepted,
  type OrganizationPendingInviteApplied,
  type OrganizationJoinOrigin,
  type OrganizationProvisioningSummary,
  type OrganizationRestMemberSummary,
  type OrganizationRestMemberTeamBinding,
  type OrganizationUpdatedMember,
  type OrganizationSettings,
  type AddOrganizationGroupGrantInput,
  type AddOrganizationTeamMemberInput,
  type ApplyOrganizationGroupEditsInput,
  type ChangeOrganizationGroupMemberInput,
  type CreateOrganizationGroupInput,
  type CreateOrganizationTeamWithMembersInput,
  type CreateOrganizationTeamInput,
  type DeleteOrganizationGroupInput,
  type GetOrganizationBillingProfileInput,
  type GetOrganizationIdByTeamIdInput,
  type GetOrganizationMembersInput,
  type GetOrganizationGroupInput,
  type GetOrganizationTeamByIdInput,
  type GetOrganizationTeamBySlugForMemberInput,
  type GetOrganizationTeamInput,
  type GetOrganizationTeamWithMembersInput,
  type GetOldestTeamInput,
  type ListMemberOrganizationGroupsInput,
  type ListOrganizationGroupsInput,
  type ListOrganizationTeamAccessInput,
  type ListOrganizationTeamsWithMembersInput,
  type OrganizationBillingProfile,
  type OrganizationWithAdministrators,
  type OrganizationGroup,
  type OrganizationGroupGrant,
  type OrganizationJoinSetting,
  type OrganizationGroupDetails,
  type OrganizationGroupPage,
  type OrganizationGroupSummary,
  type OrganizationTeam,
  type OrganizationTeamAccess,
  type OrganizationTeamWithMembers,
  type EnrichedAuditLog,
  type EnsuredPersonalWorkspace,
  type FindPersonalWorkspaceInput,
  type PersonalFeatures,
  type PersonalProjectLooks,
  type PersonalWorkspace,
  type PersonalWorkspaceInput,
  type PersonalWorkspaceFeaturesInput,
  type RemoveOrganizationGroupGrantInput,
  type RemoveOrganizationTeamMemberInput,
  type RenameOrganizationGroupInput,
  type UpdateOrganizationSettingsInput,
  type UpdateOrganizationSettingsResult,
  type UpdateOrganizationTeamInput,
  type UpdateOrganizationTeamWithMembersInput,
  type OrganizationAdministrator,
  type OrganizationIntent,
  type OrganizationUserRole,
  type MemberRoleWithSeatResult,
  type SeatRoleChangeOutcome,
  type PendingSeatRoleChange,
  type User,
  type FullyLoadedOrganization,
  type OrganizationWithMembersAndTheirTeams,
  type GroupDetail,
  type GroupListItem,
  type GroupMembershipView,
  type TeamWithProjects,
  type OrganizationDirectoryCounts,
  type OrganizationInvitedMemberIds,
  type OrganizationFounding,
  type SignUpMembership,
  type OrganizationMemberSeats,
  type OrganizationSeatOccupants,
  type OrganizationApiRemoveMemberInput,
  type OrganizationHeldSeats,
  type OrganizationMemberRemoved,
  type OrganizationSeatRemovalPreview,
  type OrganizationSeatPeak,
  type LimitCheckResult,
  type LimitType,
  type ScopeGraphOrganization,
  organizationServerConfig,
  type OrganizationServerConfig,
  SIGN_UP_DECISION_PROMPT_HANDLE,
  SIGN_UP_DECISION_PROMPT_TAG,
  type PricingModel,
  type OrganizationCurrency,
  type PendingInvitationForCaller,
  type OrganizationOpenInviteRefs,
  type PendingInvitationsByEmail,
  type PendingInvitationsForCaller,
  type SignUpReview,
  type SignUpScreeningRequest,
  type SignUpScreeningGatewayKeysCheck,
  type SignUpScreeningResult,
  type SignUpVerdict,
  type BanEmailDomainsActor,
  type BannedEmailDomainOnListed,
  type BannedEmailDomain,
  type PlusAddressChange,
  type PlusAddressDomainsActor,
  type PlusAddressDomainsChanged,
  type PlusAddressDomainsOverview,
  type SignInSecurityPolicy,
  type DocsPlaygroundPolicy,
  type OrganizationApiSeatCheckoutInput,
  type OrganizationSeatCheckoutRedirect,
  type OrganizationAdmission,
  type HeldMemberships,
  type TeamAccessContacts,
  type TeamAccessRequestOutcome,
  type OpenSeatRequests,
  type OverseerAccessStatus,
  type RequestOverseerAccessInput,
  type CompleteSeatApprovalInput,
  type MyAccessRequest,
  type RequestSeatAccessInput,
  type SeatApprovalCompletion,
  type SeatApprovalWithSeat,
  type RecordRefusedSignInInput,
  type RefusedSignInOutcome,
  type SeatRequestResolved,
  type SeatRequestScope,
  type SignUpCardDoor,
  type PiiPriceAcceptances,
} from "@langwatch/organization-contract";
import type * as organizationContractModule from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { PROJECT_KIND, projectKindsHiddenFrom } from "@langwatch/project-contract";
import { RoleApi } from "@langwatch/role-contract";
import { internalSlackBotToken, internalSlackSignupsWebhook } from "@langwatch/secrets";
import { type Instant, nowInstant, toDate } from "@langwatch/time";
import { UserApi } from "@langwatch/user-contract";

import type { OrganizationChannels } from "../channels/organization.channels.ts";
import {
  signUpCompanyScreeningGatewayKey,
  signUpScreeningGatewayKey,
} from "../channels/sign-up-decision-model.channel.ts";
import type { RefuseInboxClaimCommandData } from "../eventing/inbox-claim.events.ts";
import {
  buildInboxClaimPipeline,
  type InboxClaimDefinition,
} from "../eventing/inbox-claim.pipeline.ts";
import type { RecordAuditCommandData } from "../eventing/organization-audit.commands.ts";
import type { OrganizationAuditSender } from "../eventing/organization-audit.intent.ts";
import {
  buildOrganizationAuditPipeline,
  type OrganizationAuditDefinition,
} from "../eventing/organization-audit.pipeline.ts";
import {
  buildOrganizationLifecyclePipeline,
  type OrganizationLifecycleDefinition,
} from "../eventing/organization-lifecycle.pipeline.ts";
import type { RecordSeatLimitReachedCommandData } from "../eventing/seat-limit.events.ts";
import {
  buildSeatLimitPipeline,
  type SeatLimitDefinition,
} from "../eventing/seat-limit.pipeline.ts";
import type {
  RecordSeatChangedCommandData,
  RecordSeatSnapshotCommandData,
} from "../eventing/seat-peak.events.ts";
import { buildSeatPeakPipeline, type SeatPeakDefinition } from "../eventing/seat-peak.pipeline.ts";
import type { RecordSignUpCardEventCommandData } from "../eventing/sign-up-card.events.ts";
import {
  buildSignUpCardPipeline,
  type SignUpCardDefinition,
} from "../eventing/sign-up-card.pipeline.ts";
import type {
  AcceptSignUpScreeningCommandData,
  RecordSignUpScreenedCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../eventing/sign-up-screening.events.ts";
import {
  buildSignUpScreeningPipeline,
  type SignUpScreeningDefinition,
} from "../eventing/sign-up-screening.pipeline.ts";
import { GroupIdentityService } from "../features/group/services/group-identity.service.ts";
import type { GroupIdentity } from "../features/group/services/group-identity.service.ts";
import { OrganizationGroupScopeService } from "../features/group/services/organization-group-scope.service.ts";
import { InvitationHumanCheckGateService } from "../features/invite/services/invitation-human-check-gate.service.ts";
import { InviteCreationThrottleService } from "../features/invite/services/invite-creation-throttle.service.ts";
import { OrganizationInviteFactsService } from "../features/invite/services/invite-facts.service.ts";
import { InviteSeatCensusService } from "../features/invite/services/invite-seat-census.service.ts";
import { InviteSendThrottleService } from "../features/invite/services/invite-send-throttle.service.ts";
import { InviteService } from "../features/invite/services/invite.service.ts";
import { OrganizationInvitationDoorService } from "../features/invite/services/organization-invitation-door.service.ts";
import { OrganizationInvitationsService } from "../features/invite/services/organization-invitations.service.ts";
import type { OrganizationInvitations } from "../features/invite/services/organization-invitations.service.ts";
import { PersonalTeamScopeService } from "../features/personal-workspace/services/personal-team-scope.service.ts";
import { PersonalWorkspaceDiagnosticsService } from "../features/personal-workspace/services/personal-workspace-diagnostics.service.ts";
import type { PersonalWorkspaceDiagnostics } from "../features/personal-workspace/services/personal-workspace-diagnostics.service.ts";
import { PersonalWorkspaceIdentityService } from "../features/personal-workspace/services/personal-workspace-identity.service.ts";
import type { PersonalWorkspaceIdentity } from "../features/personal-workspace/services/personal-workspace-identity.service.ts";
import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";
import type { OrganizationSeatRepository } from "../repositories/organization-seat.repository.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import type { OrganizationTeamProject } from "../repositories/organization.repository.ts";
import { refusesDisposableEmails } from "../rules/disposable-email.rules.ts";
import { grantCallerOf } from "../rules/grant-caller.rules.ts";
import type { TeamRoleValue } from "../rules/member-role-constraints.rules.ts";
import { isTeamRoleAllowedForOrganizationRole } from "../rules/member-role-constraints.rules.ts";
import type { SeatPaymentRef } from "../rules/seat-role-change.rules.ts";
import {
  renamedCompanyOf,
  screeningModelModeOf,
  screeningModeOf,
  screeningPromptProjectOf,
} from "../rules/sign-up-screening.rules.ts";
import { BannedEmailDomainService } from "../services/banned-email-domain.service.ts";
import { InboxClaimService } from "../services/inbox-claim.service.ts";
import { LicenseLimitService } from "../services/license-limit.service.ts";
import { MemberProvenanceService } from "../services/member-provenance.service.ts";
import { MemberRoleSeatPurchaseService } from "../services/member-role-seat-purchase.service.ts";
import { OrganizationAccessNoticeService } from "../services/organization-access-notice.service.ts";
import { OrganizationAuditLogPrivacyService } from "../services/organization-audit-log-privacy.service.ts";
import { OrganizationConfirmedMemberService } from "../services/organization-confirmed-member.service.ts";
import { OrganizationDirectoryService } from "../services/organization-directory.service.ts";
import type { OrganizationDirectory } from "../services/organization-directory.service.ts";
import { OrganizationFounderService } from "../services/organization-founder.service.ts";
import { OrganizationGrantCeilingService } from "../services/organization-grant-ceiling.service.ts";
import { OrganizationInitializationService } from "../services/organization-initialization.service.ts";
import { OrganizationJoinRequestsService } from "../services/organization-join-requests.service.ts";
import type { OrganizationJoinRequests } from "../services/organization-join-requests.service.ts";
import { OrganizationLifecycleNoticeService } from "../services/organization-lifecycle-notice.service.ts";
import type { OrganizationLifecycleSenders } from "../services/organization-lifecycle-notice.service.ts";
import {
  OrganizationMemberListingService,
  type OrganizationMemberListingPage,
  type OrganizationMemberListingSenders,
} from "../services/organization-member-listing.service.ts";
import type { OrganizationGrantCache } from "../services/organization-member-role.service.ts";
import { OrganizationMembershipService } from "../services/organization-membership.service.ts";
import { OrganizationOperatorDirectoryService } from "../services/organization-operator-directory.service.ts";
import { OrganizationPiiPriceService } from "../services/organization-pii-price.service.ts";
import { OrganizationScopeGraphService } from "../services/organization-scope-graph.service.ts";
import { OrganizationSeatLeaseService } from "../services/organization-seat-lease.service.ts";
import { OrganizationSeatLicenseService } from "../services/organization-seat-license.service.ts";
import type {
  OrganizationSeatLicense,
  OrganizationPlanUser,
} from "../services/organization-seat-license.service.ts";
import { OrganizationSeatOccupancyService } from "../services/organization-seat-occupancy.service.ts";
import { OrganizationSignInPolicyService } from "../services/organization-sign-in-policy.service.ts";
import { OrganizationSignalsService } from "../services/organization-signals.service.ts";
import type { OrganizationSignals } from "../services/organization-signals.service.ts";
import { OrganizationVisibilityService } from "../services/organization-visibility.service.ts";
import type { OrganizationDemoProject } from "../services/organization-visibility.service.ts";
import { OrganizationService as OrganizationEntityService } from "../services/organization.service.ts";
import { OverseerAccessService } from "../services/overseer-access.service.ts";
import { PersonalProjectLooksService } from "../services/personal-project-looks.service.ts";
import { PlusAddressDomainService } from "../services/plus-address-domain.service.ts";
import { PlusAddressPolicyService } from "../services/plus-address-policy.service.ts";
import { PrivateDataplaneRecordService } from "../services/private-dataplane-record.service.ts";
import { type SeatHoldCheckOutcome, SeatHoldService } from "../services/seat-hold.service.ts";
import { SeatLimitNoticeService } from "../services/seat-limit-notice.service.ts";
import { SeatPeakCorrectionService } from "../services/seat-peak-correction.service.ts";
import { SeatPeakService } from "../services/seat-peak.service.ts";
import { SeatRequestService } from "../services/seat-request.service.ts";
import { SignUpAwaitingReviewService } from "../services/sign-up-awaiting-review.service.ts";
import { SignUpCardService } from "../services/sign-up-card.service.ts";
import { SignUpDecisionModelService } from "../services/sign-up-decision-model.service.ts";
import { SignUpDecisionPromptService } from "../services/sign-up-decision-prompt.service.ts";
import { SignUpMembershipService } from "../services/sign-up-membership.service.ts";
import { SignUpPolicyService } from "../services/sign-up-policy.service.ts";
import { SignUpReviewHoldService } from "../services/sign-up-review-hold.service.ts";
import { SignUpReviewService } from "../services/sign-up-review.service.ts";
import { SignUpScreeningTraceService } from "../services/sign-up-screening-trace.service.ts";
import { SignUpScreeningService } from "../services/sign-up-screening.service.ts";
import { TeamIdentityService } from "../services/team-identity.service.ts";
import type { TeamIdentity } from "../services/team-identity.service.ts";
import type { TeamManagementApi } from "../transport/team.rest.ts";

type OrganizationMemberWithUser = OrganizationWithMembersAndTheirTeams["members"][number];

/** Where Ops links point when no public origin is configured. */
const DEFAULT_APP_URL = "https://app.langwatch.ai";
/** Billing's paid fact for a seat payment, with the purpose the purchase kept on it. */
type PaidSeatFact = {
  organizationId: string;
  payment: SeatPaymentRef;
  seats?: number;
  purpose?: SeatPurchasePurpose;
};

// ---------------------------------------------------------------------------
// What the process composes this feature's application from
// ---------------------------------------------------------------------------

/** Who a write is attributed to. */
interface OrganizationCaller {
  readonly id: string;
  /** The session's address, where the transport read one; the sign-up policy matches it. */
  readonly email?: string | null;
  /** The key a management-API call arrived on; see the contract's OrganizationCaller. */
  readonly apiKeyId?: string | null;
  /** The operator acting as this person; see the contract's OrganizationCaller. */
  readonly impersonatorId?: string | null;
}

/** What the process composes this feature's application from. */
interface ServerOrganizationAppDependencies {
  organizations: OrganizationEntityService;
  piiPrice: OrganizationPiiPriceService;
  signInPolicies: OrganizationSignInPolicyService;
  membership: OrganizationMembershipService;
  groups: OrganizationGroupScopeService;
  /** The one permission service every door on this application asks. */
  permissions: AuthzApi;
}

/** The module's own logger; a part names itself after the colon. */
const logger = createLogger("langwatch:organization");

type OrganizationSetup = FeatureSetup<
  typeof OrganizationModule.dependencies,
  OrganizationServerConfig,
  OrganizationRepositories,
  OrganizationChannels
>;

type OrganizationInfrastructure = Readonly<{
  identities: PersonalWorkspaceIdentity;
  teamIdentities: TeamIdentity;
  groupIdentities: GroupIdentity;
  diagnostics?: PersonalWorkspaceDiagnostics;
  seats: OrganizationSeatLicense;
  /** The full and lite seats an organization holds, as a licence and a plan count them. */
  seatCounts: OrganizationSeatRepository;
  /** Who held a seat in a window, for the Ops seat sharing check. */
  seatOccupancy: OrganizationSeatOccupancyService;
  /** The 30-day seat holds (seat-rotation.feature), shared by admission, invites and removal. */
  seatHolds: SeatHoldService;
  seatLease: OrganizationSeatLeaseService;
  /** The invitations this deployment administers. */
  invitations: OrganizationInvitations;
  /**
   * The sender-scoped creation counter the invitation door spends before a
   * batch is written. Travels beside `invitations`: a deployment with the
   * ceremony always has the throttle.
   */
  inviteCreationThrottle: InviteCreationThrottleService;
  /** The join-request ledger. */
  joinRequests: OrganizationJoinRequests;
  signals: OrganizationSignals;
  /** Where a reached seat limit is recorded as this module's event (§9). */
  seatLimits: SeatLimitNoticeService;
  /** The plus-address rule sign-up, invitations and SCIM ask (ADR-221). */
  plusAddresses: PlusAddressPolicyService;
  /** The same rule after the fact: the newer of two accounts on one inbox goes (ADR-221 v11). */
  inboxClaims: InboxClaimService;
  /** Where a sign-up, an invitation batch and an acceptance are recorded (§9). */
  lifecycle: OrganizationLifecycleNoticeService;
  directory: OrganizationDirectory;
  /** The demo organization's person and project, or empty strings when unset. */
  demoProject: OrganizationDemoProject;
}>;

/** How many projects the two organization-wide project lookups read at most. */
const TEAM_PROJECT_LIMIT = 1_000;

/** What a team read says of one project: its name and address, never its keys. */
function teamProjectOf({ id, name, slug }: { id: string; name: string; slug: string }) {
  return { id, name, slug };
}

/** The page size the group list is read at. */
const GROUP_PAGE = { page: 1, limit: 1_000 } as const;

/**
 * The organization feature's application: implements {@link OrganizationApi}
 * and {@link TeamManagementApi} explicitly, so a `/api/teams` member this
 * class doesn't serve fails the build instead of throwing at request time.
 */
export class OrganizationModule implements OrganizationApi, TeamManagementApi {
  static readonly contract = OrganizationApi;
  static readonly dependencies = {
    permissions: AuthzApi,
    /** Identity application that answers for the caller's verified addresses. */
    identity: IdentityApi,
    /**
     * The ONE plan application every allowance in this process is read
     * through: a seat refused here and a seat counted on the usage panel have
     * to be one number.
     */
    entitlement: EntitlementApi,
    /** Where custom-role assignability is defined, for the invitation door. */
    roles: RoleApi,
    /** Sends the invitation mails; notification owns the gateway. */
    notifications: NotificationService,
    /** The seat checkout the invite door opens after bounding its invitations (C2 A). */
    billing: BillingApi,
    /** The operator emails beside each banned email domain; user owns the `User` table. */
    users: UserApi,
    /** The platform licence gate the plus-address rule applies behind (ADR-221). */
    licensing: LicensingApi,
  };
  /** Sign-up policy settings (specs/auth/sign-up-restriction.feature) and the public origin. */
  static readonly config = organizationServerConfig;
  /** The sign-ups Slack webhook (shared, ADR-132) and the screening's two AI gateway keys. */
  static readonly secrets = {
    internalSlackSignupsWebhook,
    internalSlackBotToken,
    signUpScreeningGatewayKey,
    signUpCompanyScreeningGatewayKey,
  } as const;
  #dependencies: ServerOrganizationAppDependencies;

  static async create(setup: OrganizationSetup): Promise<OrganizationModule> {
    // ADR-228: one card per person in #new-signups, drawn from organization's own card rows.
    const signUpCards = SignUpCardService.create({
      cards: setup.repositories.signUpCards,
      channel: setup.channels.signUpCards,
      blockedSignUps: setup.channels.blockedSignUps,
      appUrl: setup.config.publicBaseUrl ?? DEFAULT_APP_URL,
      now: nowInstant,
      logger,
    });
    const infrastructure = OrganizationModule.#composeInfrastructure({ setup, signUpCards });
    const organizations = OrganizationEntityService.create({
      repository: setup.repositories.organization,
      teams: setup.repositories.team,
      groups: setup.repositories.group,
      identities: infrastructure.identities,
      teamIdentities: infrastructure.teamIdentities,
      groupIdentities: infrastructure.groupIdentities,
      authz: setup.dependencies.permissions,
      grants: setup.dependencies.permissions,
      diagnostics: infrastructure.diagnostics,
      notices: infrastructure.lifecycle,
      settingsNotices: infrastructure.lifecycle,
    });
    const membershipRepository = setup.repositories.membership(setup.dependencies.permissions);
    const membership = OrganizationMembershipService.create({
      repository: membershipRepository,
      seatHolds: infrastructure.seatHolds,
      seatRequests: setup.repositories.seatRequests,
      creations: infrastructure.lifecycle,
      workspaceNotices: infrastructure.lifecycle,
      memberNotices: infrastructure.lifecycle,
      seats: infrastructure.seats,
      seatNotices: infrastructure.lifecycle,
      grantCache: AuthzApiOrganizationGrantCache.create(setup.dependencies.permissions),
      admissions: setup.dependencies.permissions,
      ceiling: OrganizationGrantCeilingService.create(setup.dependencies.permissions),
      // Resolved per call: the peer API is unreachable while the process constructs.
      testArrivals: {
        standingFor: (args) => setup.dependencies.identity.ssoTestArrival().standingFor(args),
      },
      // Resolved per call: the screening is composed below, after the sign-up policy.
      companyNames: {
        screenCompany: async (input) => {
          await application.#signUpScreening?.screenCompany(input);
        },
      },
    });
    const groups = OrganizationGroupScopeService.create({ organizations });
    const application = new OrganizationModule({
      organizations,
      piiPrice: OrganizationPiiPriceService.create({
        repository: setup.repositories.organization,
      }),
      signInPolicies: OrganizationSignInPolicyService.create({
        repository: setup.repositories.organization,
      }),
      membership,
      groups,
      permissions: setup.dependencies.permissions,
    });

    application.#infrastructure = infrastructure;
    application.#signUpMemberships = SignUpMembershipService.create(membershipRepository);
    application.#founders = OrganizationFounderService.create(membershipRepository);
    application.#signUpCards = signUpCards;
    application.#signUpAccounts = setup.dependencies.users;
    application.#licenseLimits = LicenseLimitService.create({
      seats: infrastructure.seats,
      notices: infrastructure.seatLimits,
    });
    application.#memberProvenance = MemberProvenanceService.create({
      members: membershipRepository,
    });
    application.#visibility = OrganizationVisibilityService.create({
      reader: {
        getAllForUser: (input) => membership.getAllForUser(input),
        findOrganizationWithMembers: (input) => membership.findOrganizationWithMembers(input),
        findMemberById: (input) => membership.findMemberById(input),
      },
      permissions: setup.dependencies.permissions,
      demoProject: infrastructure.demoProject,
    });
    application.#scopeGraph = OrganizationScopeGraphService.create({
      reader: setup.repositories.scopeGraph,
      permissions: setup.dependencies.permissions,
    });
    application.#personalTeamScope = PersonalTeamScopeService.create(
      setup.repositories.personalTeamScope,
    );
    application.#invitationDoor = OrganizationInvitationDoorService.create({
      invitations: infrastructure.invitations,
      directory: infrastructure.directory,
      signals: infrastructure.signals,
      lifecycle: infrastructure.lifecycle,
      creationThrottle: infrastructure.inviteCreationThrottle,
      ceiling: OrganizationGrantCeilingService.create(setup.dependencies.permissions),
      billing: setup.dependencies.billing,
      getOldestTeamId: (input) => application.getOldestTeamId(input),
      ensurePersonalWorkspace: (input, by) => application.ensurePersonalWorkspace(input, by),
    });
    application.#checkedInvitations = InvitationHumanCheckGateService.create({
      humanCheck: setup.channels.humanCheck,
      door: application.#invitationDoor,
    });
    application.#joinRequests = infrastructure.joinRequests;
    application.#seatRoleChanges = MemberRoleSeatPurchaseService.create({
      changeMemberRole: (input, by) => application.changeMemberRole(input, by),
      memberships: membershipRepository,
      billing: setup.dependencies.billing,
      pending: setup.repositories.pendingSeatRoleChanges,
      memberName: async (input) => {
        const { user } = await application.getMember(input);
        return user.name ?? user.email ?? "A member";
      },
      canManage: ({ organizationId, userId }) =>
        setup.dependencies.permissions.hasPermission({
          userId,
          permission: "organization:manage",
          organizationId,
        }),
      newId: () => generate("seatrolechange").toString(),
      baseUrl: setup.config.publicBaseUrl ?? "",
    });
    application.#initialization = OrganizationInitializationService.create({
      signals: infrastructure.signals,
      lifecycle: infrastructure.lifecycle,
      createAndAssign: (input, by) => application.createAndAssign(input, by),
      ensurePersonalWorkspace: (input, by) => application.ensurePersonalWorkspace(input, by),
    });
    application.#confirmedMember = OrganizationConfirmedMemberService.create({
      repository: membershipRepository,
    });
    application.#operatorDirectory = OrganizationOperatorDirectoryService.create({
      organizations: setup.repositories.organization,
      membership,
    });
    application.#inviteFacts = OrganizationInviteFactsService.create({
      invites: setup.repositories.invite,
    });
    application.#memberListing = OrganizationMemberListingService.create({
      organizations: setup.repositories.organization,
    });
    application.#privateDataplanes = PrivateDataplaneRecordService.create({
      routes: setup.repositories.privateClickHouseRoutes,
      accounts: setup.repositories.privateS3Accounts,
      organizations: setup.repositories.organization,
    });
    // The monthly seat peak (ADR-002): the service that opens, folds and reads it.
    application.#seatPeak = SeatPeakService.create({
      seats: setup.repositories.seats,
      peaks: setup.repositories.seatPeak,
      organizations: setup.repositories.organization,
      plans: setup.dependencies.entitlement,
    });
    // --- seat-peak corrections (ADR-002 §6): seats moved outside organization's writes ---
    application.#seatPeakCorrections = SeatPeakCorrectionService.create({
      seats: setup.repositories.seats,
      peaks: setup.repositories.seatPeak,
      organizationIdsForMember: (input) => application.organizationIdsForMember(input),
      changes: () => application.getSeatChangeSender(),
    });
    // --- end seat-peak corrections ---
    const signUpPolicy = SignUpPolicyService.create({
      settings: {
        ...setup.config.signUp,
        refuseDisposableEmails: refusesDisposableEmails({
          setting: setup.config.signUp.disposableEmails,
          isSaas: setup.config.isSaas,
        }),
      },
      repository: setup.repositories.signUpPolicy,
      bannedDomains: setup.repositories.bannedEmailDomains,
      plusAddresses: infrastructure.plusAddresses,
      authorization: setup.dependencies.permissions,
      // The addresses accepting an invitation takes; an account identity has not resolved yet
      // answers with none, and the caller's session address stands in.
      findProvenAddresses: async ({ userId }) => {
        const verified = await setup.dependencies.identity.verifiedEmailsOf({ userId });
        return verified.kind === "resolved" ? verified.emails.map((email) => email.value) : [];
      },
    });

    application.#signUpPolicy = signUpPolicy;
    const promptProject = screeningPromptProjectOf({
      setting: setup.config.signUp.screeningPromptProject,
      isSaas: setup.config.isSaas,
    });
    const screeningMode = screeningModeOf({
      setting: setup.config.signUp.screening,
      isSaas: setup.config.isSaas,
    });
    const modelRequested =
      screeningModelModeOf({
        setting: setup.config.signUp.screeningModel,
        isSaas: setup.config.isSaas,
        promptProject,
        hasSignUpKey: true,
      }) !== "off";
    const hasSignUpKey = setup.channels.signUpDecisionModel.hasKeyFor("sign_ups");
    if (modelRequested && !hasSignUpKey) {
      logger.warn(
        "sign-up decision model is off: SIGN_UP_SCREENING_GATEWAY_KEY is not set (ADR-223)",
      );
    } else if (modelRequested && !setup.channels.signUpDecisionModel.hasKeyFor("companies")) {
      logger.warn(
        "company names get no model answer: SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY is not set",
      );
    }
    const screeningModelMode = screeningModelModeOf({
      setting: setup.config.signUp.screeningModel,
      isSaas: setup.config.isSaas,
      promptProject,
      hasSignUpKey,
    });
    const signUpDecisionPrompt = SignUpDecisionPromptService.create({
      channel: setup.channels.signUpDecisionPrompt,
      source:
        promptProject.kind === "none"
          ? undefined
          : {
              projectId: promptProject.projectId,
              handle: SIGN_UP_DECISION_PROMPT_HANDLE,
              tag: SIGN_UP_DECISION_PROMPT_TAG,
            },
      signals: infrastructure.signals,
      now: nowInstant,
    });
    if (setup.role === "api" && screeningMode !== "off" && screeningModelMode !== "off") {
      // The first sign-up on a new api process finds a copy; start never waits on the read.
      setup.resources.ownService({
        name: "sign-up decision prompt warm-up",
        start: () => signUpDecisionPrompt.warm(),
        stop: () => undefined,
      });
    }
    const signUpDecisionModel = SignUpDecisionModelService.create({
      channel: setup.channels.signUpDecisionModel,
      prompt: signUpDecisionPrompt,
      signals: infrastructure.signals,
    });
    application.#signUpDecisionModel = signUpDecisionModel;
    application.#signUpScreeningModelRequested = modelRequested;
    application.#signUpScreeningTraces = SignUpScreeningTraceService.create({
      channel: setup.channels.signUpScreeningTraces,
      projectId: promptProject.kind === "project" ? promptProject.projectId : undefined,
    });
    const signUpAwaiting = SignUpAwaitingReviewService.create({
      attempts: setup.repositories.signUpAttempts,
      users: setup.dependencies.users,
      now: nowInstant,
    });
    // Before the screening, which has it accept the unlinked attempt a newer verdict frees.
    const signUpReviews = SignUpReviewService.create({
      attempts: setup.repositories.signUpAttempts,
      holds: setup.repositories.signUpReviews,
      awaiting: signUpAwaiting,
      now: nowInstant,
    });
    application.#signUpReviews = signUpReviews;
    const signUpScreening = SignUpScreeningService.create({
      mode: screeningMode,
      isSaas: setup.config.isSaas,
      modelMode: screeningModelMode,
      facts: signUpPolicy,
      attempts: setup.repositories.signUpAttempts,
      reviews: setup.repositories.signUpReviews,
      addressHolds: signUpReviews,
      users: setup.dependencies.users,
      memberships: membershipRepository,
      plans: setup.dependencies.entitlement,
      model: signUpDecisionModel,
      companySeries: {
        windowHours: setup.config.signUp.companySeriesWindowHours,
        minMatches: setup.config.signUp.companySeriesMinMatches,
      },
      signals: infrastructure.signals,
      now: nowInstant,
      newId: () => generate("signupscreening").toString(),
    });
    application.#signUpScreening = signUpScreening;
    application.#signUpReviewHold = SignUpReviewHoldService.create({
      mode: screeningMode,
      runnerGate: setup.config.signUp.runnerGate,
      reviews: setup.repositories.signUpReviews,
      attempts: setup.repositories.signUpAttempts,
      memberships: membershipRepository,
      plans: setup.dependencies.entitlement,
      screening: signUpScreening,
      awaiting: signUpAwaiting,
      releases: signUpReviews,
      users: setup.dependencies.users,
      signals: infrastructure.signals,
    });

    // ADR-223 slice 2 and ADR-228: the screening's events on each person's card, and review.
    signUpCards.useScreening({
      attempts: setup.repositories.signUpAttempts,
      companySeriesWindowHours: setup.config.signUp.companySeriesWindowHours,
      mode: screeningMode === "enforce" ? "enforce" : "watch",
    });

    application.#bannedEmailDomains = BannedEmailDomainService.create({
      repository: setup.repositories.bannedEmailDomains,
      users: setup.dependencies.users,
      now: nowInstant,
    });
    application.#plusAddressDomains = PlusAddressDomainService.create({
      repository: setup.repositories.plusAddressDomains,
      claims: setup.repositories.plusAddressDecisionClaims,
      users: setup.dependencies.users,
      rule: infrastructure.plusAddresses,
      now: nowInstant,
    });

    application.#seatRequests = OrganizationModule.#composeSeatRequests({
      setup,
      application,
      membershipRepository,
      membership,
      organizations,
      seats: infrastructure.seats,
    });
    application.#overseerAccess = OverseerAccessService.create({
      requests: setup.repositories.overseerAccessRequests,
      permissions: setup.dependencies.permissions,
      users: setup.dependencies.users,
      organizationName: async (input) => (await organizations.getBillingProfile(input)).name,
      staffSlack: setup.channels.signUpCards,
      appUrl: setup.config.publicBaseUrl ?? DEFAULT_APP_URL,
      now: () => nowInstant().epochMilliseconds,
      logger,
    });

    return application;
  }

  /** The collaborators the doors and services share, built from the setup and its peers. */
  static #composeInfrastructure({
    setup,
    signUpCards,
  }: {
    setup: OrganizationSetup;
    signUpCards: SignUpCardService;
  }): OrganizationInfrastructure {
    const { dependencies } = setup;
    const baseHost = setup.config.publicBaseUrl ?? "";
    const seatCounts = setup.repositories.seats;
    const userDirectory = setup.repositories.userDirectory;
    const signals = OrganizationSignalsService.create({ logger, cards: signUpCards });
    const seatLimits = SeatLimitNoticeService.create({ signals });
    const invites = setup.repositories.invite;
    const seatHolds = SeatHoldService.create({
      memberships: setup.repositories.membership(dependencies.permissions),
      holds: setup.repositories.seatHolds,
    });
    const throttle = InviteSendThrottleService.create(setup.repositories.inviteRateLimit);
    const inviteService = InviteService.create({
      invites,
      seats: InviteSeatCensusService.create(seatCounts, seatHolds),
      plans: dependencies.entitlement,
      grants: dependencies.permissions,
      roles: dependencies.roles,
      throttle,
      baseHost,
      mail: setup.channels.inviteMail,
    });
    const plusAddresses = PlusAddressPolicyService.create({
      allowlist: setup.repositories.plusAddressDomains,
      accounts: dependencies.users,
      isSaas: setup.config.isSaas,
      restrictEmailAliases: setup.config.signUp.restrictEmailAliases,
      licensing: dependencies.licensing,
      allowedDomains: setup.config.signUp.allowedDomains,
      adminEmails: setup.config.signUp.adminEmails,
    });

    return {
      plusAddresses,
      inboxClaims: InboxClaimService.create({ policy: plusAddresses, users: dependencies.users }),
      identities: PersonalWorkspaceIdentityService.create(),
      teamIdentities: TeamIdentityService.create(),
      groupIdentities: GroupIdentityService.create(),
      diagnostics: PersonalWorkspaceDiagnosticsService.create(logger),
      seats: OrganizationSeatLicenseService.create({
        plans: dependencies.entitlement,
        memberships: seatCounts,
        notices: seatLimits,
      }),
      seatCounts,
      seatOccupancy: OrganizationSeatOccupancyService.create({
        seats: seatCounts,
        departures: setup.repositories.departures,
      }),
      seatHolds,
      seatLease: OrganizationSeatLeaseService.create(seatCounts),
      invitations: OrganizationInvitationsService.create({
        invites: inviteService,
        repository: invites,
        throttle,
        baseHost,
        identity: dependencies.identity,
        userDirectory,
        notices: seatLimits,
      }),
      // The sender-scoped creation counter spends the same fixed-window
      // repository as the resend throttle, so both invite limits share one counter.
      inviteCreationThrottle: InviteCreationThrottleService.create({
        rateLimit: setup.repositories.inviteRateLimit,
        plans: dependencies.entitlement,
      }),
      // Identity owns the join-request ledger and its door; the Directory badge counts it.
      joinRequests: OrganizationJoinRequestsService.create(dependencies.identity),
      signals,
      seatLimits,
      lifecycle: OrganizationLifecycleNoticeService.create({
        reportError: (error) => signals.reportError(error),
      }),
      directory: OrganizationDirectoryService.create({
        identity: dependencies.identity,
        userDirectory,
      }),
      // The peer reference is stored now and called on first read, which is
      // after boot: a peer API refuses while the process is still constructing.
      demoProject: {
        get userId() {
          return dependencies.permissions.demoProject().userId;
        },
        get projectId() {
          return dependencies.permissions.demoProject().projectId;
        },
      },
    };
  }

  /** Seat requests and their bounded mail (modules/organization/specs/seat-requests.feature). */
  static #composeSeatRequests({
    setup,
    application,
    membershipRepository,
    membership,
    organizations,
    seats,
  }: {
    setup: OrganizationSetup;
    application: OrganizationModule;
    membershipRepository: OrganizationMembershipRepository;
    membership: OrganizationMembershipService;
    organizations: OrganizationEntityService;
    seats: OrganizationSeatLicense;
  }): SeatRequestService {
    const { dependencies } = setup;
    const now = () => nowInstant().epochMilliseconds;
    const organizationName = async ({ organizationId }: { organizationId: string }) =>
      (await organizations.getBillingProfile({ organizationId })).name;
    const contextOf = (): SeatRequestService => seatRequests;
    const notices = OrganizationAccessNoticeService.create({
      notices: setup.repositories.accessNotices,
      mail: setup.channels.accessNoticeMail,
      push: setup.channels.accessNoticePush,
      context: {
        recipients: (input) => contextOf().recipients(input),
        teamAccessRecipients: (input) => contextOf().teamAccessRecipients(input),
        organizationName,
        approval: (input) => contextOf().noticeApproval(input),
        // Oldest first, so the organization's pushes stay on one project while it lives.
        findPushTenants: async ({ organizationId }) =>
          (
            await organizations.listProjects({
              organizationId,
              hiddenKinds: [PROJECT_KIND.AGGREGATE],
            })
          )
            .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
            .map((project) => project.id),
      },
      requestsUrl: setup.config.publicBaseUrl
        ? `${setup.config.publicBaseUrl}/settings/directory?tab=people`
        : null,
      appUrl: setup.config.publicBaseUrl || null,
      now,
      newId: () => generate("accessnotice").toString(),
      logger,
    });
    const seatRequests: SeatRequestService = SeatRequestService.create({
      requests: setup.repositories.seatRequests,
      members: membershipRepository,
      memberships: {
        changeMemberRole: (input) => membership.changeMemberRole(input),
        setMemberDisabled: (input) => membership.setMemberDisabled(input),
        findAdministrators: (input) => membership.findAdministrators(input),
      },
      seats,
      notices,
      peers: {
        activePlan: ({ organizationId }) =>
          dependencies.entitlement.getActivePlan({ organizationId }),
        pricing: (input) => organizations.getPricing(input),
        organizationName,
        findSupportContacts: async (input) => {
          const { supportContact } = await organizations.getSettings(input);
          return supportContact ? [supportContact] : [];
        },
        billingMembers: (input) => dependencies.permissions.listBillingMembers(input),
        hasOpenInvite: (input) => setup.repositories.invite.hasOpenInviteForEmail(input),
        inviteMember: async ({ organizationId, email, invitedBy }) => {
          await application.createInvitations(
            { organizationId, validation: "strict", invites: [{ email, role: "MEMBER" }] },
            { id: invitedBy.id, email: invitedBy.email ?? null },
          );
        },
        notifySales: (input) => dependencies.billing.notifySalesOfSeatRequest(input),
        addFullSeat: ({ organizationId, customerEmail, purpose }) =>
          dependencies.billing.addFullSeat({
            organizationId,
            baseUrl: setup.config.publicBaseUrl ?? "",
            successPath: "/settings/directory?tab=people",
            customerEmail,
            purpose,
          }),
        settleSeatPayment: (input) => dependencies.billing.settleSeatPayment(input),
        canAnswerSeatRequests: ({ organizationId, userId }) =>
          dependencies.permissions.hasPermission({
            userId,
            permission: "seatRequests:manage",
            organizationId,
          }),
        projectOrganizationIds: (input) =>
          setup.repositories.organization.findLiveProjectOrganizationIds(input),
        mayRequestTeamAccess: ({ organizationId, userId }) =>
          dependencies.permissions.hasPermission({
            userId,
            permission: "members:view",
            organizationId,
          }),
      },
      payments: setup.repositories.seatApprovalPayments,
      isSaas: setup.config.isSaas,
      now,
      newId: () => generate("seatrequest").toString(),
      logger,
    });
    return seatRequests;
  }

  private constructor(dependencies: ServerOrganizationAppDependencies) {
    this.#dependencies = dependencies;
    this.#auditLogPrivacy = OrganizationAuditLogPrivacyService.create(dependencies.permissions);
    this.#personalProjectLooks = PersonalProjectLooksService.create({
      authz: dependencies.permissions,
      auditTrail: dependencies.membership,
    });
  }

  readonly #auditLogPrivacy: OrganizationAuditLogPrivacyService;
  readonly #personalProjectLooks: PersonalProjectLooksService;

  // Assigned once by `create`, immediately after the constructor: the door
  // services close over the application itself, which the constructor cannot
  // hand them.
  #infrastructure!: OrganizationInfrastructure;
  #memberProvenance!: MemberProvenanceService;
  #licenseLimits!: LicenseLimitService;
  /** The peer the worker's seat-limit subscriber tells; absent only in a test's app. */
  #visibility!: OrganizationVisibilityService;
  #scopeGraph!: OrganizationScopeGraphService;
  #personalTeamScope!: PersonalTeamScopeService;
  #invitationDoor!: OrganizationInvitationDoorService;
  #checkedInvitations!: InvitationHumanCheckGateService;
  #joinRequests!: OrganizationJoinRequests;
  #seatRoleChanges!: MemberRoleSeatPurchaseService;
  #initialization!: OrganizationInitializationService;
  #privateDataplanes!: PrivateDataplaneRecordService;
  #memberListing!: OrganizationMemberListingService;
  #confirmedMember!: OrganizationConfirmedMemberService;
  #operatorDirectory!: OrganizationOperatorDirectoryService;
  #inviteFacts!: OrganizationInviteFactsService;
  #seatRequests!: SeatRequestService;
  #overseerAccess!: OverseerAccessService;
  #seatPeak!: SeatPeakService;
  #seatPeakCorrections!: SeatPeakCorrectionService;
  #signUpMemberships!: SignUpMembershipService;
  #founders!: OrganizationFounderService;
  /** Who may sign up and found an organization; absent only in a test's app, which is open. */
  #signUpPolicy: SignUpPolicyService | null = null;
  /** One screening per sign-up (ADR-223); absent only in a test's app, which screens nobody. */
  #signUpScreening: SignUpScreeningService | null = null;
  #signUpDecisionModel: SignUpDecisionModelService | null = null;
  #signUpScreeningModelRequested = false;
  /** The review hold the gated doors ask (ADR-223 decision 3); absent only in a test's app. */
  #signUpReviewHold: SignUpReviewHoldService | null = null;
  /** The #new-signups card per screening and the flood digest; absent only in a test's app. */
  #signUpCards: SignUpCardService | null = null;
  /** Reads a new account's address, so its sign-up card learns the account (ADR-228 v4). */
  #signUpAccounts: Pick<UserApi, "findById"> | undefined;
  /** Staff accept and switch-off of screened sign-ups; absent only in a test's app. */
  #signUpReviews: SignUpReviewService | null = null;
  /** Each screening's outcome on its gateway trace; absent only in a test's app. */
  #signUpScreeningTraces: SignUpScreeningTraceService | null = null;
  #bannedEmailDomains!: BannedEmailDomainService;
  #plusAddressDomains!: PlusAddressDomainService;
  /** organization_audit's sender, once registration answers with it. */
  #auditSender: OrganizationAuditSender | undefined;

  /** The ledger actor a write is recorded under — one spelling, shared by every door. */
  #ledgerActor(by: OrganizationCaller): { type: "user"; id: string } {
    return { type: "user", id: by.id };
  }

  /** Whose holdings bound what this call may grant: the key it arrived on, else the person. */
  #grantCaller(by: OrganizationCaller): AuthzGrantCaller {
    return grantCallerOf(by);
  }

  // -- the organization, its membership and its invitations ------------------

  /** Sign-up: the caller's first organization and its first team. */
  async createAndAssign(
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
    grantsConfirmed: boolean;
  }> {
    // On an invite-only installation members join the organizations that invited them;
    // founding one is for instance administrators and the first organization.
    await this.#signUpPolicy?.assertOrganizationCreation({ userId: by.id, email: by.email });

    return this.#dependencies.membership.createAndAssign({ ...input, userId: by.id });
  }

  /** Whether this address may create a new account here. */
  async checkSignUp(
    input: Readonly<{ email: string; hasAnyAccount: boolean; door?: SignUpCardDoor }>,
  ): Promise<SignUpVerdict> {
    const verdict = (await this.#signUpPolicy?.checkSignUp(input)) ?? {
      allowed: true,
      via: "open",
    };
    // ADR-228: every door's refusal lands on the person's card; never felt by the sign-up.
    if (!verdict.allowed && input.door) {
      await this.#signUpCards?.recordRefusal({ email: input.email, door: input.door, verdict });
    }
    return verdict;
  }

  /** A refusal that stood after the door's final decision; quiet, never felt by the sign-up. */
  async recordSignUpRefusal(
    input: Readonly<{
      email: string;
      door: SignUpCardDoor;
      verdict: Extract<SignUpVerdict, { allowed: false }>;
    }>,
  ): Promise<void> {
    await this.#signUpCards?.recordRefusal(input);
  }

  /**
   * A join single sign-on made, from identity's or auth's fact: a "Joined" line on the person's
   * card, as an invitation's is (ADR-228). Throws so the peer lane redelivers (ADR-179).
   */
  async recordSsoJoin(input: Readonly<{ userId: string; organizationId: string }>): Promise<void> {
    const organization = await this.#dependencies.membership.findProvisioningSummary(
      input.organizationId,
    );
    if (!organization) return;
    const account = await this.#signUpAccounts?.findById({ id: input.userId });
    if (!account?.email) return;
    await this.#infrastructure.signals.announceJoin({
      ...input,
      userEmail: account.email,
      organizationName: organization.name,
    });
  }

  /** One screening per sign-up; never a refusal in watch mode. */
  async screenSignUp(input: SignUpScreeningRequest): Promise<SignUpScreeningResult> {
    const { provider } = input;
    const cards = this.#signUpCards;
    // ADR-228: the card keeps the provider before screening publishes its fact.
    const beforePublish =
      provider && cards
        ? ({ screeningId }: { screeningId: string }) =>
            cards.keepScreeningDoor({ email: input.email, screeningId, door: provider })
        : undefined;
    return (await this.#signUpScreening?.screen(input, { beforePublish })) ?? { outcome: "off" };
  }

  async checkSignUpScreeningGatewayKeys(): Promise<SignUpScreeningGatewayKeysCheck> {
    const modelRequested = this.#signUpScreeningModelRequested;
    if (!this.#signUpDecisionModel) {
      return { modelRequested, keys: { signUps: "not_set", companies: "not_set" } };
    }
    return this.#signUpDecisionModel.checkGatewayKeys({ modelRequested });
  }

  /** The account a door wrote after its screening, recorded in the same step. */
  async linkSignUpScreening(
    input: Readonly<{ screeningId: string; userId: string }>,
  ): Promise<void> {
    await this.#signUpScreening?.link(input);
    // ADR-228: the card learns the account, so a watch refusal shows its review buttons.
    await this.#signUpCards
      ?.recordLinked(input)
      .catch((error: unknown) => this.#infrastructure.signals.reportError(error));
  }

  /** The account a door just wrote, on its address's card, so erasing the account finds it. */
  async linkSignUpAccount(input: Readonly<{ userId: string; email: string }>): Promise<void> {
    try {
      await this.#signUpCards?.recordAccount(input);
    } catch (error) {
      this.#infrastructure.signals.reportError(error);
    }
  }

  /** Each named account's latest screening, for the Ops users list. */
  async findSignUpReviews(
    input: Readonly<{ userIds: readonly string[] }>,
  ): Promise<SignUpReview[]> {
    return (await this.#signUpReviews?.reviews(input)) ?? [];
  }

  /** Staff accepted the account's sign-up: every open review on it is cleared. */
  async acceptSignUpReview(
    input: Readonly<{ userId: string; operatorId: string }>,
  ): Promise<{ accepted: number }> {
    return (await this.#signUpReviews?.accept(input)) ?? { accepted: 0 };
  }

  /** Whether the gated doors hold this account: in enforce, or at a runner door by the gate. */
  async isUnderReview(
    input: Readonly<{ userId: string; failClosed?: boolean; runsCode?: boolean }>,
  ): Promise<boolean> {
    return (await this.#signUpReviewHold?.isUnderReview(input)) ?? false;
  }

  /** Which of these accounts wait on sign-up review now, read without screening anyone. */
  async findHeldSignUps(input: Readonly<{ userIds: readonly string[] }>): Promise<string[]> {
    return (await this.#signUpReviewHold?.findHeld(input)) ?? [];
  }

  /** Whether the gated doors hold this organization's ownerless keys, as `isUnderReview` asks. */
  async isOrganizationUnderReview(
    input: Readonly<{
      organizationId: string;
      keyPeople?: () => Promise<readonly string[]>;
      failClosed?: boolean;
      runsCode?: boolean;
    }>,
  ): Promise<boolean> {
    return (await this.#signUpReviewHold?.isOrganizationUnderReview(input)) ?? false;
  }

  /** Every invitation waiting on the caller's proven addresses, in any organization. */
  async listPendingInvitationsForCaller(
    by: OrganizationCaller,
  ): Promise<PendingInvitationsForCaller> {
    return this.#invitationDoor.listPendingForCaller({ userId: by.id });
  }

  /** Every pending invitation on one address, in any organization: the operator's lookup. */
  async findPendingInvitationsByEmail(
    input: Readonly<{ email: string }>,
  ): Promise<PendingInvitationsByEmail> {
    return this.#invitationDoor.findPendingByEmail(input);
  }

  /** Every open invitation on one address, in any organization: ids only. */
  async findPendingInvitesForEmail(
    input: Readonly<{ email: string }>,
  ): Promise<OrganizationOpenInviteRefs> {
    return this.#invitationDoor.findOpenByEmail(input);
  }

  /** The invitation waiting for a caller who belongs to no organization yet. */
  async getPendingInvitation(by: OrganizationCaller): Promise<PendingInvitationForCaller> {
    return (
      this.#signUpPolicy?.getPendingInvitation({ userId: by.id, email: by.email }) ?? {
        inviteCode: null,
      }
    );
  }

  /** Removes one seat, attributed to the caller who asked for it. */
  deleteMember(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller | null,
  ): Promise<void> {
    return this.#dependencies.membership.deleteMember({ ...input, actingUserId: by?.id ?? null });
  }

  async removeMember(
    input: OrganizationApiRemoveMemberInput,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberRemoved> {
    const { seatGivenToUserId, seatHandoverFailed } =
      await this.#dependencies.membership.removeMember({
        organizationId: input.organizationId,
        userId: input.userId,
        actingUserId: by.id,
        giveSeatToUserId: input.giveSeatToUserId ?? null,
        caller: this.#grantCaller(by),
      });
    return { success: true, seatGivenToUserId, seatHandoverFailed };
  }

  async getSeatRemovalPreview(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<OrganizationSeatRemovalPreview> {
    const preview = await this.#infrastructure.seatHolds.removalPreview(input);
    return {
      holdsFullSeat: preview.holdsFullSeat,
      seatFreesAt: preview.seatFreesAt ? toDate(preview.seatFreesAt) : null,
      waiting: preview.waiting
        ? {
            userId: preview.waiting.userId,
            name: preview.waiting.name,
            email: preview.waiting.email,
          }
        : null,
    };
  }

  async listHeldSeats(input: Readonly<{ organizationId: string }>): Promise<OrganizationHeldSeats> {
    const holds = await this.#infrastructure.seatHolds.findHeld(input);
    return {
      heldSeats: holds.map((hold) => ({
        userId: hold.userId,
        name: hold.name,
        email: hold.email,
        seatTakenAt: toDate(hold.seatTakenAt),
        seatFreesAt: toDate(hold.heldUntil),
        reason: hold.reason,
      })),
    };
  }

  holdSeatOfDepartingMember(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<void> {
    return this.#infrastructure.seatHolds.holdSeatOfDepartingMember(input);
  }

  async takeBackHeldSeat(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<void> {
    await this.#infrastructure.seatHolds.takeBackHeldSeat(input);
  }

  openSeatRequestForAdmission(
    input: Readonly<{ organizationId: string; userId: string; admission: OrganizationAdmission }>,
  ): Promise<void> {
    return this.#seatRequests.openForAdmission({ ...input, requestedSeat: "MEMBER" });
  }

  /**
   * The hourly seat hold check (seat-rotation.feature): ended holds go, and the people waiting
   * longest take the seats that freed. Answers who it admitted and which organizations failed.
   */
  runSeatHoldCheck(): Promise<SeatHoldCheckOutcome> {
    return this.#dependencies.membership.runSeatHoldCheck();
  }

  acquireSeatLease(
    input: Readonly<{ organizationId: string }>,
  ): Promise<Readonly<{ holder: string; renewEveryMs: number }>> {
    return this.#infrastructure.seatLease.acquire(input);
  }

  renewSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<boolean> {
    return this.#infrastructure.seatLease.renew(input);
  }

  releaseSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<void> {
    return this.#infrastructure.seatLease.release(input);
  }

  /**
   * Frees a seat reversibly. The acting user travels whole, since the disable guard identifies the
   * operator by more than their id.
   */
  setMemberDisabled(
    input: Readonly<{ organizationId: string; userId: string; disabled: boolean }>,
    by: (OrganizationCaller & { name?: string | null; email?: string | null }) | null,
  ): Promise<void> {
    return this.#dependencies.membership.setMemberDisabled({
      ...input,
      actingUser: by ? { id: by.id, name: by.name ?? null, email: by.email ?? null } : null,
    });
  }

  /**
   * Refuses when this removal would leave the organization without an administrator who can sign
   * in.
   */
  assertRemovalKeepsAnAdministrator(input: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    return this.#dependencies.membership.assertRemovalKeepsAnAdministrator(input);
  }

  /** Every organization the caller can reach, fully loaded. */
  getAllForUser(
    input: Readonly<{ isDemo: boolean; demoProjectUserId: string; demoProjectId: string }>,
    by: OrganizationCaller,
  ): Promise<FullyLoadedOrganization[]> {
    return this.#dependencies.membership.getAllForUser({ ...input, userId: by.id });
  }

  /**
   * Saves the settings form and hands back whether turning trace sharing off means every
   * existing share link now has to be revoked (ADR-057) — only the write saw the stored value
   * beforehand, so the answer is carried through rather than dropped here.
   */
  getJoinSetting(input: { organizationId: string }): Promise<OrganizationJoinSetting> {
    return this.#dependencies.signInPolicies.getJoinSetting(input);
  }

  saveJoinSetting(input: {
    organizationId: string;
    setting: OrganizationJoinSetting;
  }): Promise<void> {
    return this.#dependencies.signInPolicies.saveJoinSetting(input);
  }

  getSessionPolicy(input: { organizationId: string }): Promise<{ maxSessionDurationDays: number }> {
    return this.#dependencies.signInPolicies.getSessionPolicy(input);
  }

  getDocsPlaygroundPolicy(input: { organizationId: string }): Promise<DocsPlaygroundPolicy> {
    return this.#dependencies.signInPolicies.getDocsPlaygroundPolicy(input);
  }

  /**
   * Off records the fact api-key revokes every live docs session key on (ADR-185), so turning
   * it on again revives none of them. The record is awaited: a lost one would leave keys live.
   */
  async saveDocsPlaygroundPolicy({
    organizationId,
    docsPlaygroundSessionsEnabled,
    changedByUserId = null,
  }: {
    organizationId: string;
    docsPlaygroundSessionsEnabled: boolean;
    changedByUserId?: string | null;
  }): Promise<void> {
    await this.#dependencies.signInPolicies.saveDocsPlaygroundPolicy({
      organizationId,
      docsPlaygroundSessionsEnabled,
    });
    if (docsPlaygroundSessionsEnabled) return;
    await this.#infrastructure.lifecycle.docsPlaygroundSessionsDisabled({
      organizationId,
      changedByUserId,
    });
  }

  getSignInSecurityPolicy(input: { organizationId: string }): Promise<SignInSecurityPolicy> {
    return this.#dependencies.signInPolicies.getSignInSecurityPolicy(input);
  }

  updateSignInSecurityPolicy(input: {
    organizationId: string;
    policy: SignInSecurityPolicy;
  }): Promise<void> {
    return this.#dependencies.signInPolicies.updateSignInSecurityPolicy(input);
  }

  findSignInSecurityPoliciesForUser(input: { userId: string }): Promise<SignInSecurityPolicy[]> {
    return this.#dependencies.signInPolicies.findSignInSecurityPoliciesForUser(input);
  }

  findConfiguredSignInSecurityPolicies(): Promise<SignInSecurityPolicy[]> {
    return this.#dependencies.signInPolicies.findConfiguredSignInSecurityPolicies();
  }

  saveSessionPolicy(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<void> {
    return this.#dependencies.signInPolicies.saveSessionPolicy(input);
  }

  getPricing(input: {
    organizationId: string;
  }): Promise<{ pricingModel: PricingModel | null; currency: "USD" | "EUR" }> {
    return this.#dependencies.organizations.getPricing(input);
  }

  getDatasetLimits(input: {
    organizationId: string;
  }): Promise<{ attachmentMaxBytes: number | null }> {
    return this.#dependencies.organizations.getDatasetLimits(input);
  }

  isInstantEvalsOptedIn(input: { organizationId: string }): Promise<boolean> {
    return this.#dependencies.organizations.isInstantEvalsOptedIn(input);
  }

  recordInstantEvalsOptIn(input: { organizationId: string; userId: string }): Promise<void> {
    return this.#dependencies.organizations.recordInstantEvalsOptIn(input);
  }

  isPiiRedactionModelAccepted(input: { organizationId: string }): Promise<boolean> {
    return this.#dependencies.piiPrice.isPiiRedactionModelAccepted(input);
  }

  recordPiiRedactionModelAcceptance(input: {
    organizationId: string;
    userId: string;
  }): Promise<void> {
    return this.#dependencies.piiPrice.recordPiiRedactionModelAcceptance(input);
  }

  getPiiPriceAcceptances(input: { organizationId: string }): Promise<PiiPriceAcceptances> {
    return this.#dependencies.piiPrice.getPiiPriceAcceptances(input);
  }

  recordPiiChecksPriceAcceptance(input: { organizationId: string; userId: string }): Promise<void> {
    return this.#dependencies.piiPrice.recordPiiChecksPriceAcceptance(input);
  }

  recordPiiChecksStaffCharge(input: { organizationId: string }): Promise<void> {
    return this.#dependencies.piiPrice.recordPiiChecksStaffCharge(input);
  }

  withdrawPiiChecksStaffCharge(input: { organizationId: string }): Promise<void> {
    return this.#dependencies.piiPrice.withdrawPiiChecksStaffCharge(input);
  }

  readGuidedOnboardingState(input: { organizationId: string }): Promise<GuidedOnboardingRecord> {
    return this.#dependencies.organizations.readGuidedOnboardingState(input);
  }

  writeGuidedOnboardingState(input: {
    organizationId: string;
    record: GuidedOnboardingRecord;
  }): Promise<GuidedOnboardingRecord> {
    return this.#dependencies.organizations.writeGuidedOnboardingState(input);
  }

  async updateSettings(
    input: UpdateOrganizationSettingsInput,
    by: Readonly<{ id: string }> | null,
  ): Promise<UpdateOrganizationSettingsResult> {
    const renamedTo = await this.#renamedTo({ input, by });
    const result = await this.#dependencies.organizations.updateSettings(input, by);
    try {
      await this.#recordTraceSharingDisabledIfRequired({
        organizationId: input.organizationId,
        result,
        by,
      });
    } finally {
      // The rename is stored: a later step that fails must not leave it unscreened.
      if (renamedTo !== null && by) {
        await this.#signUpScreening?.screenCompany({ userId: by.id, companyName: renamedTo });
      }
    }

    return result;
  }

  /**
   * A person's new company name, or null when it stays: a rename is checked like a founding. A
   * stored name that cannot be read is reported, and the submitted one is checked.
   */
  async #renamedTo({
    input,
    by,
  }: {
    input: UpdateOrganizationSettingsInput;
    by: Readonly<{ id: string }> | null;
  }): Promise<string | null> {
    if (!by || !input.name || !this.#signUpScreening) return null;
    const stored = await this.#dependencies.organizations
      .getSettings({ organizationId: input.organizationId })
      .then(
        ({ name }) => name,
        (failure: unknown) => {
          this.#infrastructure.signals.reportError(failure, {
            tags: { part: "sign-up-company-check" },
          });
          return null;
        },
      );
    const rename = renamedCompanyOf({ submitted: input.name, stored });
    return rename.kind === "renamed" ? rename.companyName : null;
  }

  /** Trace sharing switched off: share revokes each project's links from its own side (§9, R7). */
  async #recordTraceSharingDisabledIfRequired({
    organizationId,
    result,
    by,
  }: {
    organizationId: string;
    result: UpdateOrganizationSettingsResult;
    by: Readonly<{ id: string }> | null;
  }): Promise<void> {
    if (!result.traceShareRevocationRequired) return;

    const projectIds = await this.#dependencies.organizations.listProjectIds(organizationId);
    await this.#infrastructure.lifecycle.traceSharingDisabled({
      organizationId,
      projectIds,
      changedByUserId: by?.id ?? null,
    });
  }

  getSettings(input: { organizationId: string }): Promise<OrganizationSettings> {
    return this.#dependencies.organizations.getSettings(input);
  }

  listMembers(input: {
    organizationId: string;
    includeDisabled?: boolean;
    offset?: number;
    limit?: number;
  }): Promise<{ members: OrganizationRestMemberSummary[]; totalCount: number }> {
    return this.#dependencies.membership.listMembers(input);
  }

  getMember(input: {
    organizationId: string;
    userId: string;
  }): Promise<OrganizationRestMemberSummary & { teams: OrganizationRestMemberTeamBinding[] }> {
    return this.#dependencies.membership.getMember(input);
  }

  /** One member's role or disabled status, changed; the acting user travels whole, as above. */
  updateMember(
    input: Readonly<{
      organizationId: string;
      userId: string;
      role?: OrganizationUserRole;
      disabled?: boolean;
    }>,
    by: (OrganizationCaller & { name?: string | null; email?: string | null }) | null,
  ): Promise<OrganizationUpdatedMember> {
    return this.#dependencies.membership.updateMember({
      ...input,
      actingUser:
        by && by.id !== SYSTEM_ACTORS.managementApi
          ? { id: by.id, name: by.name ?? null, email: by.email ?? null }
          : null,
      caller: by ? this.#grantCaller(by) : { type: "anonymous" },
    });
  }

  createForProvisioning(input: { name: string; slug?: string }): Promise<{
    organization: { id: string; name: string };
    team: { id: string; slug: string; name: string };
  }> {
    return this.#dependencies.membership.createForProvisioning(input);
  }

  listProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]> {
    return this.#dependencies.membership.listProvisioningSummaries();
  }

  ensureSystemOrganization(): Promise<{ id: string }> {
    return this.#dependencies.membership.ensureSystemOrganization();
  }

  findProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary | null> {
    return this.#dependencies.membership.findProvisioningSummary(organizationId);
  }

  getProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary> {
    return this.#dependencies.membership.getProvisioningSummary(organizationId);
  }

  getMemberAccessBreakdown(
    input: Readonly<{
      organizationId: string;
      userId: string;
      userName: string | null;
      userEmail: string | null;
    }>,
  ): Promise<AuthzAccessBreakdownOutput> {
    return this.#dependencies.permissions.getAccessBreakdown(input);
  }

  createSelfHostedCustomer(input: { organizationId: string; name: string }): Promise<void> {
    return this.#dependencies.membership.createSelfHostedCustomer(input);
  }

  findSelfHostedCustomers(): Promise<{ organizationId: string; organizationName: string }[]> {
    return this.#dependencies.membership.findSelfHostedCustomers();
  }

  findFoundedBetween(input: {
    fromMs: number;
    toMs: number;
    followUntilMs: number;
  }): Promise<OrganizationFounding[]> {
    return this.#dependencies.membership.findFoundedBetween(input);
  }

  findSignUpMemberships(input: Readonly<{ userId: string }>): Promise<SignUpMembership[]> {
    return this.#signUpMemberships.findSignUpMemberships(input);
  }

  findRepresentatives(input: {
    organizationId: string;
  }): Promise<{ userId: string; organizationName: string }[]> {
    return this.#dependencies.membership.findRepresentatives(input);
  }

  deleteProvisionedOrganization(input: { organizationId: string }): Promise<void> {
    return this.#dependencies.membership.deleteProvisionedOrganization(input);
  }

  async createMembership(
    input: Readonly<{
      organizationId: string;
      userId: string;
      admittedBy?: Readonly<{ actor: LedgerActor; commandId: string }>;
      seat?: "MEMBER" | "DEVELOPER";
      origin?: OrganizationJoinOrigin;
    }>,
  ): Promise<OrganizationAdmission> {
    const admission = await this.#dependencies.membership.createMembership(input);
    // The admission stands whether or not its seat request could be opened.
    await this.#seatRequests
      .openForAdmission({
        organizationId: input.organizationId,
        userId: input.userId,
        requestedSeat: input.seat,
        admission,
      })
      .catch((error: unknown) => this.#infrastructure.signals.reportError(error));
    // A held seat is recorded when it is given (admitWaitingMember); a repeat call adds nothing.
    if (admission.outcome === "created" && !admission.pending) {
      this.#infrastructure.lifecycle.memberAdmitted({
        organizationId: input.organizationId,
        userId: input.userId,
        role: admission.seat,
        via: "create_membership",
      });
    }
    return admission;
  }

  recordRefusedSignIn(input: RecordRefusedSignInInput): Promise<RefusedSignInOutcome> {
    return this.#seatRequests.recordRefusedSignIn(input);
  }

  isSeatRequested(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean> {
    return this.#seatRequests.isSeatRequested(input);
  }

  listOpenSeatRequests(input: Readonly<{ organizationId: string }>): Promise<OpenSeatRequests> {
    return this.#seatRequests.listOpen(input);
  }

  approveSeatRequest(
    input: SeatRequestScope,
    by: OrganizationCaller,
  ): Promise<SeatRequestResolved> {
    return this.#seatRequests.approve({ ...input, by: planUserOf(by) });
  }

  declineSeatRequest(
    input: SeatRequestScope,
    by: OrganizationCaller,
  ): Promise<SeatRequestResolved> {
    return this.#seatRequests.decline({ ...input, by: planUserOf(by) });
  }

  approveSeatRequestWithSeat(
    input: SeatRequestScope,
    by: OrganizationCaller,
  ): Promise<SeatApprovalWithSeat> {
    return this.#seatRequests.approveWithSeat({ ...input, by: planUserOf(by) });
  }

  completeSeatApproval(
    input: CompleteSeatApprovalInput,
    by: OrganizationCaller,
  ): Promise<SeatApprovalCompletion> {
    return this.#seatRequests.completeSeatApproval({ ...input, by: planUserOf(by) });
  }

  requestSeatAccess(
    input: RequestSeatAccessInput,
    by: OrganizationCaller,
  ): Promise<MyAccessRequest> {
    return this.#seatRequests.requestAccess({ ...input, userId: by.id });
  }

  getMyAccessRequest(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<MyAccessRequest> {
    return this.#seatRequests.myAccessRequest({ ...input, userId: by.id });
  }

  getHeldMemberships(by: OrganizationCaller): Promise<HeldMemberships> {
    return this.#seatRequests.heldMemberships({ userId: by.id });
  }

  getTeamAccessContacts(input: Readonly<{ organizationId: string }>): Promise<TeamAccessContacts> {
    return this.#seatRequests.teamAccessContacts(input);
  }

  requestTeamAccess(
    input: Readonly<{ organizationId: string; projectSlug?: string }>,
    by: OrganizationCaller,
  ): Promise<TeamAccessRequestOutcome> {
    return this.#seatRequests.requestTeamAccess({
      organizationId: input.organizationId,
      userId: by.id,
      projectSlug: input.projectSlug ?? null,
    });
  }

  getOverseerAccess(input: Readonly<{ organizationId: string }>): Promise<OverseerAccessStatus> {
    return this.#overseerAccess.status(input);
  }

  requestOverseerAccess(
    input: RequestOverseerAccessInput,
    by: OrganizationCaller,
  ): Promise<OverseerAccessStatus> {
    return this.#overseerAccess.request({
      organizationId: input.organizationId,
      userId: by.id,
      reason: input.reason ?? null,
    });
  }

  /**
   * Whether a user is a member of an organization — a door the feature-flag resolver asks on every
   * organization-targeted read, to gate whether the caller may see a flag's answer.
   */
  isMember(input: { organizationId: string; userId: string }): Promise<boolean> {
    return this.#dependencies.organizations.isMember(input);
  }

  /**
   * The batched form of {@link isMember}, for the feature-flag resolver: the workspace switcher
   * asks a flag per listed organization, and this avoids a membership query per row.
   */
  listAllIds(input?: OrganizationIdPageInput): Promise<OrganizationIdPage> {
    return this.#dependencies.organizations.listAllIds(input);
  }

  searchForOperators(input: {
    query: string;
    limit: number;
  }): Promise<OrganizationOperatorSummary[]> {
    return this.#operatorDirectory.search(input);
  }

  findForOperators(input: {
    organizationIds: readonly string[];
  }): Promise<OrganizationOperatorSummary[]> {
    return this.#operatorDirectory.find(input);
  }

  /** Ids, counts and a creation time only: the snapshot a staff investigation reads (ADR-202). */
  async getOpsSnapshot(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationOpsSnapshot> {
    const { organizationId } = input;
    const row = await this.#operatorDirectory.findRow({ organizationId });
    if (!row) throw new OrganizationNotFoundError(organizationId);
    const [members, invites, teams, projectIds] = await Promise.all([
      this.listMembers({ organizationId, includeDisabled: true, limit: 1 }),
      this.listPendingInvitations({ organizationId }),
      this.listTeams({ organizationId, page: 1, limit: 1 }),
      this.#dependencies.organizations.listProjectIds(organizationId),
    ]);
    return {
      organizationId,
      createdAt: row.createdAt.epochMilliseconds,
      membersCount: members.totalCount,
      pendingInvitesCount: invites.filter(({ displayStatus }) => displayStatus === "PENDING")
        .length,
      teamsCount: teams.pagination.total,
      projectIds: projectIds.toSorted(),
    };
  }

  findInviteFacts(input: Readonly<{ organizationId: string }>): Promise<OrganizationInviteFact[]> {
    return this.#inviteFacts.findFacts(input);
  }

  countUsage(input: { organizationIds: readonly string[] }): Promise<OrganizationUsageCount> {
    return this.#dependencies.organizations.countUsage(input);
  }

  memberOrganizationIds(input: { userId: string; organizationIds: string[] }): Promise<string[]> {
    return this.#dependencies.organizations.memberOrganizationIds(input);
  }

  findBySsoDomain(
    input: Readonly<{ domain: string }>,
  ): Promise<{ id: string; name: string; ssoProvider: string | null } | null> {
    return this.#dependencies.signInPolicies.findBySsoDomain(input);
  }

  countMembershipsForUser(input: Readonly<{ userId: string }>): Promise<number> {
    return this.#dependencies.membership.countMembershipsForUser(input);
  }

  holdsConfirmedMember(input: Readonly<{ organizationId: string }>): Promise<boolean> {
    return this.#confirmedMember.holdsConfirmedMember(input);
  }

  organizationIdsForMember(input: { userId: string; activeOnly?: boolean }): Promise<string[]> {
    return this.#dependencies.organizations.organizationIdsForMember(input);
  }

  getOrganizationMembers(input: GetOrganizationMembersInput): Promise<string[]> {
    return this.#dependencies.organizations.getOrganizationMembers(input);
  }

  getOldestTeamId(input: GetOldestTeamInput): Promise<string> {
    return this.#dependencies.organizations.getOldestTeamId(input);
  }

  getOrganizationIdByTeamId(input: GetOrganizationIdByTeamIdInput): Promise<string> {
    return this.#dependencies.organizations.getOrganizationIdByTeamId(input);
  }

  /** One organization with its members and each member's teams. */
  findOrganizationWithMembers(
    input: Readonly<{ organizationId: string; includeDeactivated: boolean }>,
    by: OrganizationCaller,
  ): Promise<OrganizationWithMembersAndTheirTeams | null> {
    return this.#dependencies.membership.findOrganizationWithMembers({
      ...input,
      userId: by.id,
    });
  }

  /** One member, redacted to what the calling member may see. */
  findMemberById(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberWithUser | null> {
    return this.#dependencies.membership.findMemberById({ ...input, currentUserId: by.id });
  }

  /** The organization's members and which of them an invitation brought. */
  getInvitedMemberIds(input: { organizationId: string }): Promise<OrganizationInvitedMemberIds> {
    return this.#memberProvenance.getInvitedMemberIds(input);
  }

  /** Every member of one organization, for the member pickers. */
  getAllMembers(input: { organizationId: string }): Promise<User[]> {
    return this.#dependencies.membership.getAllMembers(input.organizationId);
  }

  findMembersIncludingDeactivated(input: { organizationId: string }): Promise<User[]> {
    return this.#dependencies.membership.findMembersIncludingDeactivated(input);
  }

  findMembersWithDepartments(input: { organizationId: string }): Promise<
    {
      userId: string;
      departmentId: string | null;
      disabledAt: Instant | null;
      user: { name: string | null; email: string | null };
    }[]
  > {
    return this.#dependencies.membership.findMembersWithDepartments(input);
  }

  assignMemberDepartment(input: {
    organizationId: string;
    userId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    return this.#dependencies.membership.assignMemberDepartment(input);
  }

  findMemberDepartments(input: {
    organizationId: string;
    userIds: readonly string[];
  }): Promise<{ userId: string; departmentId: string | null }[]> {
    return this.#dependencies.membership.findMemberDepartments(input);
  }

  findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]> {
    return this.#dependencies.membership.findMemberTeamIds(input);
  }

  findTeamsWithDepartments(input: {
    organizationId: string;
  }): Promise<{ id: string; name: string; departmentId: string | null }[]> {
    return this.#dependencies.membership.findTeamsWithDepartments(input);
  }

  assignTeamDepartment(input: {
    organizationId: string;
    teamId: string;
    departmentId: string | null;
  }): Promise<boolean> {
    return this.#dependencies.membership.assignTeamDepartment(input);
  }

  /** Every administrator who can still sign in, named. */
  findAdministrators(input: { organizationId: string }): Promise<OrganizationAdministrator[]> {
    return this.#dependencies.membership.findAdministrators(input);
  }

  /**
   * The role a user holds in the organization owning one team — read by the project-protections
   * resolver, since a user with no team binding may still reach a project via an org-wide role.
   */
  findUserOrgRoleByTeamId(input: {
    userId: string;
    teamId: string;
  }): Promise<OrganizationUserRole | null> {
    return this.#dependencies.membership.findUserOrgRoleByTeamId(input);
  }

  /**
   * The organization's declared primary intent (ADR-038), or null where it was
   * never set. The governance setup screen reads it to decide which checklist
   * the organization is being walked through.
   */
  findPrimaryIntent(organizationId: string): Promise<OrganizationIntent | null> {
    return this.#dependencies.membership.findPrimaryIntent(organizationId);
  }

  /** Makes the caller's personal workspace in this organization exist. */
  ensurePersonalWorkspace(input: PersonalWorkspaceInput): Promise<EnsuredPersonalWorkspace>;
  ensurePersonalWorkspace(
    input: Omit<PersonalWorkspaceInput, "userId">,
    by: OrganizationCaller,
  ): Promise<EnsuredPersonalWorkspace>;
  ensurePersonalWorkspace(
    input: PersonalWorkspaceInput | Omit<PersonalWorkspaceInput, "userId">,
    by?: OrganizationCaller,
  ): Promise<EnsuredPersonalWorkspace> {
    const userId = by?.id ?? ("userId" in input ? input.userId : void 0);
    if (userId === void 0) throw new Error("A user is required to ensure a personal workspace");
    return this.#dependencies.organizations.ensurePersonalWorkspace({ ...input, userId });
  }

  /**
   * The caller's personal workspace in this organization; `TeamNotFoundError`
   * when they have none. The read half of `ensurePersonalWorkspace` above, for
   * the callers that must not create one as a side effect of asking.
   */
  getPersonalWorkspace(input: FindPersonalWorkspaceInput): Promise<PersonalWorkspace>;
  getPersonalWorkspace(
    input: Omit<FindPersonalWorkspaceInput, "userId">,
    by: OrganizationCaller,
  ): Promise<PersonalWorkspace>;
  getPersonalWorkspace(
    input: FindPersonalWorkspaceInput | Omit<FindPersonalWorkspaceInput, "userId">,
    by?: OrganizationCaller,
  ): Promise<PersonalWorkspace> {
    const userId = by?.id ?? ("userId" in input ? input.userId : void 0);
    if (userId === void 0) throw new Error("A user is required to find a personal workspace");
    return this.#dependencies.organizations.getPersonalWorkspace({ ...input, userId });
  }

  /** Changes one member's role inside one team. */
  async updateTeamMemberRole(
    input: Readonly<{ teamId: string; userId: string; role: string; customRoleId?: string }>,
    by: OrganizationCaller,
  ): Promise<void> {
    const team = await this.getTeamById({ teamId: input.teamId });
    return this.#dependencies.membership.updateTeamMemberRole({
      ...input,
      organizationId: team.organizationId,
      currentUserId: by.id,
      caller: this.#grantCaller(by),
    });
  }

  /** Changes one member's organization role, with its team-role fallout. */
  changeMemberRole(
    input: Readonly<{
      organizationId: string;
      userId: string;
      role: OrganizationUserRole;
      teamRoleUpdates?: { teamId: string; userId: string; role: string; customRoleId?: string }[];
      planUser?: { id: string; name?: string | null; email?: string | null };
      /** Writes only while the member's role version still reads this. */
      expectedRoleVersion?: number;
      /** The paid role change this write applies. */
      roleChangeId?: string;
    }>,
    by: OrganizationCaller | null,
  ): Promise<{ teamsLeftWithoutAdmin: { id: string; name: string }[] }> {
    return this.#dependencies.membership.changeMemberRole({
      ...input,
      currentUserId: by?.id ?? null,
      // No caller to answer for: nothing is held, so any grant is beyond it.
      caller: by ? this.#grantCaller(by) : { type: "anonymous" },
    });
  }

  /** A role change that needs one more full seat (role-change-seat.feature). */
  changeMemberRoleWithSeat(
    input: Readonly<{
      organizationId: string;
      userId: string;
      role: OrganizationUserRole;
      quotedAt?: number;
    }>,
    by: OrganizationCaller,
  ): Promise<MemberRoleWithSeatResult> {
    return this.#seatRoleChanges.changeWithSeat(input, by);
  }

  /** A seat offer refused for two live subscriptions: billing keeps it for the admin who tried. */
  recordBlockedRoleChange(
    input: Readonly<{ organizationId: string; userId: string; role: OrganizationUserRole }>,
    by: OrganizationCaller,
  ): Promise<{ recorded: boolean }> {
    return this.#seatRoleChanges.recordBlocked(input, by);
  }

  completeSeatRoleChange(
    input: Readonly<{ organizationId: string; changeId: string }>,
  ): Promise<SeatRoleChangeOutcome> {
    return this.#seatRoleChanges.complete(input);
  }

  pendingSeatRoleChange(
    input: Readonly<{ organizationId: string; userId: string }>,
  ): Promise<PendingSeatRoleChange> {
    return this.#seatRoleChanges.pendingFor(input);
  }

  /** Billing's paid fact for a seat payment: the role change waiting on it applies once (§9). */
  applySeatPaymentPaid(input: Readonly<PaidSeatFact>): Promise<void> {
    return this.#seatRoleChanges.paymentPaid(input);
  }

  /** Billing's paid fact for a seat payment: the seat request approval waiting on it completes. */
  approvePaidSeatRequest(input: Readonly<PaidSeatFact>): Promise<void> {
    return this.#seatRequests.paymentPaid(input);
  }

  /** Billing's fact that seat checkouts were left unpaid: the changes waiting on them failed. */
  failSeatPaymentsAbandoned(
    input: Readonly<{ organizationId: string; subscriptionIds: readonly string[] }>,
  ): Promise<void> {
    return this.#seatRoleChanges.paymentsAbandoned(input);
  }

  /** The organization's audit trail, one page at a time. */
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
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }> {
    return this.#dependencies.membership.getAuditLogs(input);
  }

  getWithAdministrators(input: {
    organizationId: string;
  }): Promise<OrganizationWithAdministrators> {
    return this.#dependencies.organizations.getWithAdministrators(input);
  }

  updateSentPlanLimitAlert(input: { organizationId: string; sentAt: Instant }): Promise<void> {
    return this.#dependencies.organizations.updateSentPlanLimitAlert(input);
  }

  /** Billing's checkout currency, applied from its fact by the lifecycle subscriber (R42). */
  updateCurrency(input: { organizationId: string; currency: OrganizationCurrency }): Promise<void> {
    return this.#dependencies.organizations.updateCurrency(input);
  }

  /** Billing's pricing model, applied from its fact by the lifecycle subscriber (R42). */
  updatePricingModel(input: { organizationId: string; pricingModel: PricingModel }): Promise<void> {
    return this.#dependencies.organizations.updatePricingModel(input);
  }

  /** Licensing's hosted-service switch, applied from its fact by the lifecycle subscriber. */
  switchConnectService(input: {
    organizationId: string;
    service: string;
    enabled: boolean;
  }): Promise<void> {
    return this.#dependencies.organizations.switchConnectService(input);
  }

  /** How licensing's last sync ended, applied from its fact by the lifecycle subscriber. */
  updateConnectSyncOutcome(input: {
    organizationId: string;
    at: Instant;
    error: string | null;
  }): Promise<void> {
    return this.#dependencies.organizations.updateConnectSyncOutcome(input);
  }

  /** Licensing's stored licence, applied from its fact; the key is read from licensing's row. */
  setLicense(input: {
    organizationId: string;
    licenseKeyFingerprint: string;
    expiresAt: Instant;
    validatedAt: Instant | null;
  }): Promise<void> {
    return this.#dependencies.organizations.setLicense(input);
  }

  /** Licensing's cleared licence, applied from its fact by the lifecycle subscriber. */
  clearLicense(input: { organizationId: string }): Promise<void> {
    return this.#dependencies.organizations.clearLicense(input);
  }

  findSupportContact(input: { organizationId: string }): Promise<string | null> {
    return this.#dependencies.organizations.findSupportContact(input);
  }

  /** The billing-facing profile, which is also where the display name lives. */
  getBillingProfile(
    input: GetOrganizationBillingProfileInput,
  ): Promise<OrganizationBillingProfile> {
    return this.#dependencies.organizations.getBillingProfile(input);
  }

  // -- teams -----------------------------------------------------------------

  /** One team by id. */
  getTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.getTeam(input);
  }

  findPersonalTeamOwners(
    input: Readonly<{ organizationId: string; teamIds: readonly string[] }>,
  ): Promise<{ teamId: string; ownerUserId: string | null }[]> {
    return this.#dependencies.organizations.findPersonalTeamOwners(input);
  }

  createTeam(input: CreateOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.createTeam(input);
  }

  addTeamMember(input: AddOrganizationTeamMemberInput): Promise<void> {
    return this.#dependencies.organizations.addTeamMember(input);
  }

  /** One team by id, without naming its organization. */
  getTeamById(input: GetOrganizationTeamByIdInput): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.getTeamById(input);
  }

  /** The team behind a `/[team]` route, resolved for the caller. */
  getTeamBySlugForMember(
    input: Omit<GetOrganizationTeamBySlugForMemberInput, "userId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.getTeamBySlugForMember({ ...input, userId: by.id });
  }

  listTeams(
    input: organizationContractModule.ListOrganizationTeamsInput,
  ): Promise<organizationContractModule.OrganizationTeamPage> {
    return this.#dependencies.organizations.listTeams(input);
  }

  /** One team's members, filtered against what the caller may see. */
  getTeamWithMembers(
    input: Omit<GetOrganizationTeamWithMembersInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamWithMembers> {
    return this.#dependencies.organizations.getTeamWithMembers({
      ...input,
      callerUserId: by.id,
    });
  }

  /** The organization's teams with their members, filtered the same way. */
  listTeamsWithMembers(
    input: Omit<ListOrganizationTeamsWithMembersInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamWithMembers[]> {
    return this.#dependencies.organizations.listTeamsWithMembers({
      ...input,
      callerUserId: by.id,
    });
  }

  /** The access matrix the team-permissions screen renders. */
  listTeamAccess(input: ListOrganizationTeamAccessInput): Promise<OrganizationTeamAccess[]> {
    return this.#dependencies.organizations.listTeamAccess(input);
  }

  /** Creates a team with its initial members, attributed to its caller. */
  createTeamWithMembers(
    input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.createTeamWithMembers({
      ...input,
      caller: this.#grantCaller(by),
      actor: this.#ledgerActor(by),
    });
  }

  /** Saves the team settings form's whole diff, attributed to its caller. */
  updateTeamWithMembers(
    input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#dependencies.organizations.updateTeamWithMembers({
      ...input,
      caller: this.#grantCaller(by),
      actor: this.#ledgerActor(by),
    });
  }

  /**
   * Renames one team, scoped to the caller credential's organization —
   * never the team's own, which would let one org's token rename another's
   * team. Distinct from `updateTeamWithMembers`, which demands the full diff.
   */
  updateTeam(input: UpdateOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.updateTeam(input);
  }

  /** Archives one team. */
  archiveTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam> {
    return this.#dependencies.organizations.archiveTeam(input);
  }

  /**
   * The bindings that make somebody a member of a team, read through the
   * one permission service this application already holds — not an
   * injected authorization accessor, which no composition supplies.
   */
  listTeamMemberBindings(
    input: AuthzListTeamMemberBindingsInput,
  ): Promise<Map<string, AuthzTeamMemberBinding[]>> {
    return this.#dependencies.permissions.listTeamMemberBindings(input);
  }

  /** Removes one member from a team, attributed to its caller. */
  removeTeamMember(
    input: Omit<RemoveOrganizationTeamMemberInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#dependencies.organizations.removeTeamMember({
      ...input,
      actor: this.#ledgerActor(by),
    });
  }

  // -- groups ----------------------------------------------------------------

  /** Every group in the organization, one page at a time. */
  listGroups(input: ListOrganizationGroupsInput): Promise<OrganizationGroupPage> {
    return this.#dependencies.organizations.listGroups(input);
  }

  /** One group with its bindings and its members. */
  getGroup(input: GetOrganizationGroupInput): Promise<OrganizationGroupDetails> {
    return this.#dependencies.organizations.getGroup(input);
  }

  /** The groups one member is in. */
  listGroupsForMember(
    input: ListMemberOrganizationGroupsInput,
  ): Promise<OrganizationGroupSummary[]> {
    return this.#dependencies.organizations.listGroupsForMember(input);
  }

  listGroupIdsForMember(input: ListMemberOrganizationGroupsInput): Promise<string[]> {
    return this.#dependencies.organizations.groupService.listGroupIdsForMember(input);
  }

  resolveBindingScopeNames(input: {
    organizationId: string;
    bindings: readonly organizationContractModule.OrganizationGroupGrant[];
  }): Promise<ReadonlyMap<string, string>> {
    return this.#dependencies.groups.resolveBindingScopeNames(input);
  }

  /** Creates a group, attributed to the caller who asked for it. */
  createGroup(
    input: Omit<CreateOrganizationGroupInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroup> {
    return this.#dependencies.organizations.createGroup({
      ...input,
      caller: this.#grantCaller(by),
      actor: this.#ledgerActor(by),
    });
  }

  /** Renames one group. */
  renameGroup(input: RenameOrganizationGroupInput): Promise<OrganizationGroup> {
    return this.#dependencies.organizations.renameGroup(input);
  }

  /** Deletes one group, attributed to the caller who asked for it. */
  deleteGroup(
    input: Omit<DeleteOrganizationGroupInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#dependencies.organizations.deleteGroup({
      ...input,
      actor: this.#ledgerActor(by),
    });
  }

  /** Adds one member to a group. */
  addGroupMember(input: ChangeOrganizationGroupMemberInput, by: OrganizationCaller): Promise<void> {
    return this.#dependencies.organizations.addGroupMember({
      ...input,
      caller: this.#grantCaller(by),
    });
  }

  /** Removes one member from a group. */
  removeGroupMember(input: ChangeOrganizationGroupMemberInput): Promise<void> {
    return this.#dependencies.organizations.removeGroupMember(input);
  }

  /** Every access binding one group holds. */
  listGroupBindings(input: GetOrganizationGroupInput): Promise<OrganizationGroupGrant[]> {
    return this.#dependencies.organizations.listGroupBindings(input);
  }

  /** Adds one access binding to a group, attributed to its caller. */
  addGroupGrant(
    input: Omit<AddOrganizationGroupGrantInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroupGrant> {
    return this.#dependencies.organizations.addGroupGrant({
      ...input,
      caller: this.#grantCaller(by),
      actor: this.#ledgerActor(by),
    });
  }

  /** Removes one access binding from a group, attributed to its caller. */
  removeGroupGrant(
    input: Omit<RemoveOrganizationGroupGrantInput, "actor">,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#dependencies.organizations.removeGroupGrant({
      ...input,
      actor: this.#ledgerActor(by),
    });
  }

  /** Applies the group editor's whole diff, attributed to its caller. */
  applyGroupEdits(
    input: Omit<ApplyOrganizationGroupEditsInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#dependencies.organizations.applyGroupEdits({
      ...input,
      caller: this.#grantCaller(by),
      actor: this.#ledgerActor(by),
    });
  }

  // -- the personal workspace's own feature switches -------------------------
  //
  // All three take the caller rather than reading one, because who is asking
  // IS the authorization here: a personal workspace belongs to its owner, and
  // the service refuses a caller who is not that owner.

  /** Which product areas this personal workspace offers. */
  getPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.#dependencies.organizations.getPersonalWorkspaceFeatures({
      ...input,
      callerUserId: by.id,
    });
  }

  /** Turns every personal-workspace feature on. */
  enableAllPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.#dependencies.organizations.enableAllPersonalWorkspaceFeatures({
      ...input,
      callerUserId: by.id,
    });
  }

  /** Turns every personal-workspace feature off. */
  disableAllPersonalWorkspaceFeatures(
    input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.#dependencies.organizations.disableAllPersonalWorkspaceFeatures({
      ...input,
      callerUserId: by.id,
    });
  }

  // -- the doors -------------------------------------------------------------
  //
  // What each namespace calls once its transport has stated access. The
  // orchestration below used to live in the transports, where nothing could
  // reach it without a router.

  /** Every organization the caller can reach, redacted for them. */
  listVisibleOrganizations(
    input: Readonly<{ isDemo: boolean }>,
    by: OrganizationCaller,
  ): Promise<FullyLoadedOrganization[]> {
    return this.#visibility.listVisible(input, by);
  }

  /** The caller's scope graph, narrowed; the host versions it. */
  getScopeGraph(by: OrganizationCaller): Promise<ScopeGraphOrganization[]> {
    return this.#scopeGraph.getScopeGraph(by);
  }

  getOrganizationWithMembersForPicker(
    input: Readonly<{ organizationId: string; includeDeactivated: boolean }>,
    by: OrganizationCaller,
  ): Promise<OrganizationWithMembersAndTheirTeams> {
    return this.#visibility.getWithMembersForPicker(input, by);
  }

  getMemberOrRefuse(
    input: Readonly<{ organizationId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationMemberWithUser> {
    return this.#visibility.getMemberOrRefuse(input, by);
  }

  async createInvitations(
    input: OrganizationApiCreateInvitationsInput,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteCreated[]> {
    return this.#checkedInvitations.create(input, by);
  }

  async revokeInvitation(
    input: Readonly<{ organizationId: string; inviteId: string }>,
  ): Promise<void> {
    return this.#invitationDoor.revoke(input);
  }

  async resendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteResent> {
    return this.#invitationDoor.resend(input);
  }

  async extendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteExtended> {
    return this.#invitationDoor.extend(input);
  }

  async listPendingInvitations(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationListedInvite[]> {
    return this.#invitationDoor.list(input);
  }

  async checkInvitesWithinCaller(
    input: Readonly<{
      organizationId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#invitationDoor.checkInvitesWithinCaller(input, by);
  }

  createSeatCheckoutWithInvites(
    input: OrganizationApiSeatCheckoutInput,
    by: OrganizationCaller,
  ): Promise<OrganizationSeatCheckoutRedirect> {
    return this.#invitationDoor.checkoutSeats(input, by);
  }

  async createPaymentPendingInvites(
    input: Readonly<{
      organizationId: string;
      subscriptionId: string;
      invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[];
    }>,
    by: OrganizationCaller,
  ): Promise<void> {
    return this.#invitationDoor.createPaymentPending(input, by);
  }

  async cancelPaymentPendingInvites(
    input: Readonly<{ organizationId: string; subscriptionIds: readonly string[] }>,
  ): Promise<void> {
    return this.#invitationDoor.cancelPaymentPending(input);
  }

  findSeatOccupantsSince(
    input: Readonly<{ organizationId: string; since: number }>,
  ): Promise<OrganizationSeatOccupants> {
    return this.#infrastructure.seatOccupancy.findSince(input);
  }

  async countMemberSeats(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationMemberSeats> {
    return this.#infrastructure.seatCounts.countMemberSeats(input.organizationId);
  }

  /** organization_seat_limit: organization records the fact, billing subscribes (§9). */
  seatLimitPipeline(): SeatLimitDefinition {
    return buildSeatLimitPipeline();
  }

  /** organization_lifecycle: the same in every role, since its peers react from their side (§9). */
  lifecyclePipeline(): OrganizationLifecycleDefinition {
    return buildOrganizationLifecyclePipeline({
      billingFacts: this,
      licensingFacts: this,
      memberFacts: this,
    });
  }

  /**
   * Authz's proven offboarding took the seat. The fact's moment keys the removal, so a
   * redelivered fact records it once; a deleted organisation throws OrganizationNotFoundError.
   */
  async recordMemberOffboarded(input: {
    organizationId: string;
    userId: string;
    offboardedByUserId: string | null;
    occurredAt: number;
    heldFullSeat?: boolean;
  }): Promise<void> {
    await this.getWithAdministrators({ organizationId: input.organizationId });
    await this.#infrastructure.lifecycle.memberRemoved({
      organizationId: input.organizationId,
      userId: input.userId,
      removedByUserId: input.offboardedByUserId,
      occurredAt: input.occurredAt,
      heldFullSeat: input.heldFullSeat,
    });
  }

  /** User erased an account it held in this organisation: recorded once, by nobody; gone throws. */
  async recordMemberErased(input: {
    organizationId: string;
    userId: string;
    occurredAt: number;
    heldFullSeat?: boolean;
  }): Promise<void> {
    await this.getWithAdministrators({ organizationId: input.organizationId });
    await this.#infrastructure.lifecycle.memberRemoved({
      organizationId: input.organizationId,
      userId: input.userId,
      removedByUserId: null,
      occurredAt: input.occurredAt,
      heldFullSeat: input.heldFullSeat,
    });
  }

  /** Records the organizations routed to their own ClickHouse or S3; the worker's job calls it. */
  recordPrivateDataplanes(): Promise<{ organizations: number }> {
    return this.#privateDataplanes.recordSeen();
  }

  /** Records one page of organizations' stored presence switches, for the presence step. */
  recordStoredPresenceSettingPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<{ lastOrganizationId: string | null; organizations: number }> {
    return this.#dependencies.organizations.recordStoredPresenceSettingPage(input);
  }

  connectLifecycle(senders: OrganizationLifecycleSenders): void {
    this.#infrastructure.lifecycle.connect(senders);
  }

  /** The member listing's sender, from the same pipeline. */
  connectMemberListing(senders: OrganizationMemberListingSenders): void {
    this.#memberListing.connect(senders);
  }

  /** The `organization:record-founders` step's page: each organization's founder, where missing. */
  recordFoundersPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<{ lastOrganizationId: string | null; organizations: number; recorded: number }> {
    return this.#founders.recordFoundersPage(input);
  }

  /**
   * The `organization:list-member-facts` step's page: one page of organizations' active members.
   */
  listMemberFactsPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<OrganizationMemberListingPage> {
    return this.#memberListing.listPage(input);
  }

  /** organization_audit: audit facts committed with their change; audit-log reacts (§9). */
  auditPipeline({ processStore }: { processStore: ProcessStore }): OrganizationAuditDefinition {
    return buildOrganizationAuditPipeline({
      sender: () => this.#auditSender,
      retention: processStore,
    });
  }

  connectAudit(
    commands: Readonly<{ recordAudit: EventingCommandSender<RecordAuditCommandData> }>,
  ): void {
    this.#auditSender = commands.recordAudit;
  }

  /** signup_screening: the screened fact, its card and trace, the attempt sweep and erasure. */
  signUpScreeningPipeline({
    processStore,
  }: {
    processStore: ProcessStore;
  }): SignUpScreeningDefinition {
    return buildSignUpScreeningPipeline({
      attempts: {
        sweep: async () =>
          ((await this.#signUpScreening?.sweep()) ?? 0) + ((await this.#signUpCards?.sweep()) ?? 0),
        eraseForUser: async (input) => {
          // Cards first: they find an unlinked card by the address the attempts still hold.
          await this.#signUpCards?.eraseForPerson({ userId: input.userId, email: null });
          await this.#signUpScreening?.eraseForUser(input);
        },
      },
      cards: {
        recordScreened: async (input) => {
          await this.#signUpCards?.recordScreened(input);
        },
        recordReview: async (input) => {
          await this.#signUpCards?.recordReview(input);
        },
        digest: async () => {
          await this.#signUpCards?.digest();
        },
      },
      reviews: {
        switchedOff: async (input) => {
          await this.#signUpReviews?.switchedOff(input);
        },
      },
      traces: {
        recordOutcome: async (input) => {
          await this.#signUpScreeningTraces?.recordOutcome(input);
        },
      },
      retention: processStore,
    });
  }

  connectSignUpScreening(
    commands: Readonly<{
      recordSignUpScreened: EventingCommandSender<RecordSignUpScreenedCommandData>;
      acceptSignUpScreening: EventingCommandSender<AcceptSignUpScreeningCommandData>;
      recordSignUpScreeningSwitchedOff: EventingCommandSender<RecordSignUpScreeningSwitchedOffCommandData>;
    }>,
  ): void {
    this.#signUpScreening?.connect(commands.recordSignUpScreened);
    this.#signUpReviews?.connect(commands);
  }

  /** signup_card (ADR-228): each person's card, synced in its own ordered lane. */
  signUpCardPipeline(): SignUpCardDefinition {
    return buildSignUpCardPipeline({
      cards: {
        sync: async (input) => {
          await this.#signUpCards?.sync(input);
        },
        recordBlocked: async (input) => {
          await this.#signUpCards?.recordBlocked(input);
        },
        recordAccount: async ({ userId }) => {
          const account = await this.#signUpAccounts?.findById({ id: userId });
          if (account?.email)
            await this.#signUpCards?.recordAccount({ userId, email: account.email });
        },
        recordJoined: (input) => this.recordSsoJoin(input),
      },
    });
  }

  connectSignUpCard(
    commands: Readonly<{
      recordSignUpCardEvent: EventingCommandSender<RecordSignUpCardEventCommandData>;
    }>,
  ): void {
    this.#signUpCards?.connect(commands.recordSignUpCardEvent);
  }

  /** organization_inbox_claim: user's created fact settles a new account's inbox (ADR-221 v11). */
  inboxClaimPipeline(): InboxClaimDefinition {
    return buildInboxClaimPipeline({ claims: this.#infrastructure.inboxClaims });
  }

  connectInboxClaim(
    commands: Readonly<{ refuseInboxClaim: EventingCommandSender<RefuseInboxClaimCommandData> }>,
  ): void {
    this.#infrastructure.inboxClaims.connect(commands.refuseInboxClaim);
  }

  connectSeatLimit(
    commands: Readonly<{
      recordSeatLimitReached: EventingCommandSender<RecordSeatLimitReachedCommandData>;
    }>,
  ): void {
    this.#infrastructure.seatLimits.connect(commands.recordSeatLimitReached);
  }

  // --- organization_seat_peak (ADR-002) ---

  /** organization_seat_peak: seat changes and the opening count, folded per organization. */
  seatPeakPipeline({ processStore }: { processStore: ProcessStore }): SeatPeakDefinition {
    return buildSeatPeakPipeline({
      fold: (input) => this.#seatPeak.fold(input),
      opener: this.#seatPeak,
      sender: () => this.getSeatChangeSender(),
      retention: processStore,
      corrections: this.#seatPeakCorrections,
    });
  }

  connectSeatPeak(
    commands: Readonly<{
      recordSeatChanged: EventingCommandSender<RecordSeatChangedCommandData>;
      recordSeatSnapshot: EventingCommandSender<RecordSeatSnapshotCommandData>;
    }>,
  ): void {
    this.#seatPeak.connect(commands);
  }

  /** The seat-change sender for the outbox that commits changes; throws before registration. */
  getSeatChangeSender(): Pick<
    EventingCommandSender<RecordSeatChangedCommandData>,
    "send" | "sendBatch"
  > {
    return this.#seatPeak.getChangeSender();
  }

  findBannedEmailDomains(): Promise<BannedEmailDomain[]> {
    return this.#bannedEmailDomains.find();
  }

  findListedBannedEmailDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]> {
    return this.#bannedEmailDomains.findListed({ domains: input.domains });
  }

  banEmailDomains(
    input: Readonly<{
      domains: readonly string[];
      reason: string | null;
      by: BanEmailDomainsActor;
      onListed?: BannedEmailDomainOnListed;
    }>,
  ): Promise<BannedEmailDomain[]> {
    return this.#bannedEmailDomains.ban(input);
  }

  async unbanEmailDomain(input: Readonly<{ domain: string }>): Promise<void> {
    await this.#bannedEmailDomains.unban({ domain: input.domain });
  }

  findPlusAddressDomains(): Promise<PlusAddressDomainsOverview> {
    return this.#plusAddressDomains.find();
  }

  findListedPlusAddressDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]> {
    return this.#plusAddressDomains.findListed({ domains: input.domains });
  }

  changePlusAddressDomains(
    input: Readonly<{
      change: PlusAddressChange;
      domains: readonly string[];
      reason: string | null;
      by: PlusAddressDomainsActor;
    }>,
  ): Promise<PlusAddressDomainsChanged> {
    return this.#plusAddressDomains.change(input);
  }

  async getSeatPeak(input: Readonly<{ organizationId: string }>): Promise<OrganizationSeatPeak> {
    return this.#seatPeak.read({
      organizationId: input.organizationId,
      now: nowInstant().epochMilliseconds,
    });
  }

  /** Opens one page of organizations' seat counts, for the opening-snapshot step. */
  openSeatPeakPage(input: {
    afterOrganizationId: string | null;
    limit: number;
    dryRun: boolean;
  }): Promise<{ lastOrganizationId: string | null; organizations: number; opened: number }> {
    return this.#seatPeak.openPage({ ...input, occurredAt: nowInstant().epochMilliseconds });
  }

  // --- end organization_seat_peak ---

  async checkLimit(
    input: Readonly<{ organizationId: string; limitType: LimitType }>,
    by: OrganizationPlanUser,
  ): Promise<LimitCheckResult> {
    return this.#licenseLimits.check(input, by);
  }

  async checkAllLimits(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationPlanUser,
  ): Promise<Record<LimitType, LimitCheckResult>> {
    return this.#licenseLimits.checkAll(input, by);
  }

  async reportLimitBlocked(
    input: Readonly<{ organizationId: string; limitType: LimitType }>,
    by: OrganizationPlanUser,
  ): Promise<void> {
    return this.#licenseLimits.reportBlocked(input, by);
  }

  async approvePaymentPendingInvites(
    input: Readonly<{ subscriptionId: string; organizationId: string }>,
  ): Promise<void> {
    return this.#invitationDoor.approvePaymentPending(input);
  }

  async acceptInvitation(
    input: Readonly<{ inviteCode: string; humanCheck: OrganizationHumanCheck }>,
    by: OrganizationCaller,
  ): Promise<OrganizationInviteAccepted> {
    return this.#checkedInvitations.accept(input, by);
  }

  async getInviteLanding(input: Readonly<{ inviteCode: string }>): Promise<InviteLanding> {
    return this.#invitationDoor.landing(input);
  }

  async requestFreshInvite(input: Readonly<{ inviteCode: string }>): Promise<void> {
    return this.#invitationDoor.requestFresh(input);
  }

  async applyPendingInvite(
    input: Readonly<{ userId: string; organizationId: string; email: string }>,
  ): Promise<OrganizationPendingInviteApplied> {
    return this.#invitationDoor.applyPending(input);
  }

  /**
   * One team-role change, with two guards ahead of it: a personal team is
   * never role-administered from here, and a Lite Member seat allows the
   * Viewer role only. The custom-role plan is declared on the door.
   */
  async changeTeamMemberRole(
    input: Readonly<{ teamId: string; userId: string; role: string; customRoleId?: string }>,
    by: OrganizationCaller,
  ): Promise<void> {
    await this.#personalTeamScope.assertNoPersonalTeamScope({
      scopes: [{ scopeType: "TEAM", scopeId: input.teamId }],
    });

    const organizationId = await this.#dependencies.organizations.getOrganizationIdByTeamId({
      teamId: input.teamId,
    });

    // Custom roles too: the member's seat, read by the write, must not move under it.
    await this.#infrastructure.seats.withSeat({
      organizationId,
      work: async (lease) => {
        if (!isOrganizationApiCustomRole(input.role)) {
          await this.#assertBuiltInTeamRoleAllowed({ organizationId, input });
        }
        await lease.assertHeld();
        await this.updateTeamMemberRole(input, by);
      },
    });
  }

  /**
   * The audit trail. `auditLog:view` was asked at the organization tier by the declaration; a
   * project FILTER earns the same question at the project tier, so a project-scoped grant cannot
   * widen a read to rows outside it. Details of a closed personal project stay with its owner.
   */
  async readAuditLogs(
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
  ): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }> {
    if (input.projectId) {
      const permitted = await this.#dependencies.permissions.hasPermission({
        userId: by.id,
        permission: "auditLog:view",
        projectId: input.projectId,
      });
      if (!permitted) throw new AuditTrailDeniedError();
    }

    const page = await this.getAuditLogs(input);
    const auditLogs = await this.#auditLogPrivacy.hideDetails({
      organizationId: input.organizationId,
      reader: by,
      auditLogs: page.auditLogs,
    });
    return { ...page, auditLogs };
  }

  /** Who looked inside the caller's own personal project (ADR-272); refused to anyone else. */
  getPersonalProjectLooks(
    { organizationId, projectId }: Readonly<{ organizationId: string; projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalProjectLooks> {
    return this.#personalProjectLooks.findForOwner({ organizationId, projectId, readerId: by.id });
  }

  /** The Directory's tab badges: each a count, so no tab's list is read to number it. */
  async getDirectoryCounts(
    input: Readonly<{ organizationId: string }>,
  ): Promise<OrganizationDirectoryCounts> {
    const { organizationId } = input;
    const [members, invites, requests, groups, teams] = await Promise.all([
      this.listMembers({ organizationId, includeDisabled: true, limit: 1 }),
      this.listPendingInvitations({ organizationId }),
      this.#joinRequests.pendingForOrganization({ organizationId }),
      this.listGroups({ organizationId, page: 1, limit: 1 }),
      this.#dependencies.organizations.teamService.countTeams({ organizationId }),
    ]);

    return {
      members: members.totalCount,
      openInvites: invites.filter(
        ({ displayStatus }) => displayStatus === "PENDING" || displayStatus === "EXPIRED",
      ).length,
      joinRequests: requests.length,
      groups: groups.pagination.total,
      teams: teams.shared,
      personalWorkspaces: teams.personal,
    };
  }

  // -- the team doors --------------------------------------------------------

  /** Every team the caller can see, each with the projects that sit in it. */
  async listTeamsWithProjects(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<TeamWithProjects[]> {
    const callerCanManage = await this.#canManage({ organizationId: input.organizationId, by });
    const [teams, projects] = await Promise.all([
      this.listTeamsWithMembers({ organizationId: input.organizationId, callerCanManage }, by),
      this.#dependencies.organizations.listProjects({
        organizationId: input.organizationId,
        hiddenKinds: await this.#projectKindsHiddenFrom({
          organizationId: input.organizationId,
          userId: by.id,
        }),
        limit: TEAM_PROJECT_LIMIT,
      }),
    ]);

    return teams.map((team) => ({
      ...team,
      projects: projects.filter((project) => project.teamId === team.id).map(teamProjectOf),
    }));
  }

  /** The access matrix an administrator edits: who holds what, and through what. */
  async listTeamAccessMatrix(
    input: Readonly<{ organizationId: string }>,
    by: OrganizationCaller,
  ): Promise<OrganizationTeamAccess[]> {
    // organization:manage can come from a custom role, so it does not make the caller an admin.
    const projects = await this.#dependencies.organizations.listProjects({
      organizationId: input.organizationId,
      hiddenKinds: await this.#projectKindsHiddenFrom({
        organizationId: input.organizationId,
        userId: by.id,
      }),
      limit: TEAM_PROJECT_LIMIT,
    });

    return this.listTeamAccess({
      organizationId: input.organizationId,
      projects: projects.map(({ id, name, teamId }) => ({ id, name, teamId })),
    });
  }

  async getTeamWithProjects(
    input: Readonly<{ organizationId: string; slug: string }>,
    by: OrganizationCaller,
  ): Promise<TeamWithProjects> {
    const callerCanManage = await this.#canManage({ organizationId: input.organizationId, by });
    const team = await this.getTeamWithMembers({ ...input, callerCanManage }, by);
    const projects = await this.listProjectsByTeam({
      organizationId: input.organizationId,
      teamId: team.id,
      callerUserId: by.id,
    });

    return { ...team, projects: projects.map(teamProjectOf) };
  }

  async updateTeamMembers(
    input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<void> {
    await this.updateTeamWithMembers(input, by);
  }

  async createTeamWithGatedMembers(
    input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationTeam> {
    return this.createTeamWithMembers(input, by);
  }

  async archiveTeamById(input: Readonly<{ teamId: string }>): Promise<void> {
    const team = await this.getTeamById(input);

    await this.archiveTeam({ teamId: team.id, organizationId: team.organizationId });
  }

  async removeTeamMemberById(
    input: Readonly<{ teamId: string; userId: string }>,
    by: OrganizationCaller,
  ): Promise<void> {
    const team = await this.getTeamById({ teamId: input.teamId });

    await this.removeTeamMember({ ...input, organizationId: team.organizationId }, by);
  }

  // -- the group doors -------------------------------------------------------

  /** Every group, each binding carrying the scope name an administrator reads. */
  async listGroupsWithScopeNames(
    input: Readonly<{ organizationId: string }>,
  ): Promise<GroupListItem[]> {
    const page = await this.listGroups({ ...input, ...GROUP_PAGE });
    const scopeNames = await this.resolveBindingScopeNames({
      organizationId: input.organizationId,
      bindings: page.data.flatMap(({ grants }) => grants),
    });

    return page.data.map((group) => ({
      id: group.id,
      name: group.name,
      slug: group.slug,
      externalId: group.externalId,
      scimSource: group.scimSource,
      memberCount: group.memberCount,
      grants: group.grants.map((binding) => ({
        ...binding,
        scopeName: scopeNames.get(binding.scopeId) ?? null,
      })),
      createdAt: group.createdAt,
    })) as GroupListItem[];
  }

  async getGroupWithScopeNames(input: GetOrganizationGroupInput): Promise<GroupDetail> {
    const group = await this.getGroup(input);
    const scopeNames = await this.resolveBindingScopeNames({
      organizationId: input.organizationId,
      bindings: group.grants,
    });

    return {
      id: group.id,
      name: group.name,
      slug: group.slug,
      externalId: group.externalId,
      scimSource: group.scimSource,
      grants: group.grants.map((binding) => ({
        ...binding,
        scopeName: scopeNames.get(binding.scopeId) ?? null,
      })),
      members: group.members,
    } as GroupDetail;
  }

  async createLicensedGroup(
    input: Omit<CreateOrganizationGroupInput, "actor" | "caller">,
    by: OrganizationCaller,
  ): Promise<OrganizationGroup> {
    return this.createGroup(input, by);
  }

  /** Which groups one person is in, as the member drawer renders them. */
  async listMemberGroupsWithScopeNames(
    input: ListMemberOrganizationGroupsInput,
  ): Promise<GroupMembershipView[]> {
    const groups = await this.listGroupsForMember(input);
    const scopeNames = await this.resolveBindingScopeNames({
      organizationId: input.organizationId,
      bindings: groups.flatMap(({ grants }) => grants),
    });

    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      scimSource: group.scimSource,
      grants: group.grants.map((binding) => ({
        id: binding.id,
        role: binding.role,
        customRoleName: binding.customRoleName,
        scopeType: binding.scopeType,
        scopeName: scopeNames.get(binding.scopeId) ?? binding.scopeId,
      })),
    })) as GroupMembershipView[];
  }

  // -- the sign-up ceremony --------------------------------------------------

  initializeOrganization(
    input: OnboardingInitializeOrganizationInput,
    by: OrganizationCaller,
  ): Promise<Omit<OrganizationInitialized, "projectSlug">> {
    return this.#initialization.initialize(input, by);
  }

  recordIntegrationMethod(input: Readonly<{ userId: string; selection: string }>): void {
    this.#initialization.recordIntegrationMethod(input);
  }

  // -- the personal workspace's own switches, as the door names them ---------

  readPersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.getPersonalWorkspaceFeatures(input, by);
  }

  enablePersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.enableAllPersonalWorkspaceFeatures(input, by);
  }

  disablePersonalWorkspaceFeatures(
    input: Readonly<{ projectId: string }>,
    by: OrganizationCaller,
  ): Promise<PersonalFeatures> {
    return this.disableAllPersonalWorkspaceFeatures(input, by);
  }

  #canManage(input: { organizationId: string; by: OrganizationCaller }): Promise<boolean> {
    return this.#dependencies.permissions.hasPermission({
      userId: input.by.id,
      permission: "organization:manage",
      organizationId: input.organizationId,
    });
  }

  /**
   * A Lite Member seat allows the Viewer team role only, and moving one off
   * Viewer costs a full seat. Both are asked here, in that order, because the
   * first is a rule and the second is a licence.
   */
  async #assertBuiltInTeamRoleAllowed(params: {
    organizationId: string;
    input: Readonly<{ teamId: string; userId: string; role: string }>;
  }): Promise<void> {
    const { organizationId, input } = params;
    const organizationRole = await this.#dependencies.membership.findUserOrgRoleByTeamId({
      userId: input.userId,
      teamId: input.teamId,
    });

    if (organizationRole !== "EXTERNAL") return;

    if (
      !isTeamRoleAllowedForOrganizationRole({
        organizationRole: "EXTERNAL",
        teamRole: input.role as TeamRoleValue,
      })
    ) {
      throw new LiteMemberViewerOnlyError();
    }

    await this.#dependencies.membership.assertTeamRoleChangeWithinSeatLimits({
      organizationId,
      teamId: input.teamId,
      userId: input.userId,
    });
  }

  /** The projects that live in one team, as this caller may see them; a null caller is no admin. */
  async listProjectsByTeam(input: {
    organizationId: string;
    teamId: string;
    callerUserId: string | null;
  }): Promise<OrganizationTeamProject[]> {
    return this.#dependencies.organizations.listProjects({
      organizationId: input.organizationId,
      teamId: input.teamId,
      hiddenKinds: await this.#projectKindsHiddenFrom({
        organizationId: input.organizationId,
        userId: input.callerUserId,
      }),
    });
  }

  /** Only an organisation admin sees an aggregate project (ADR-177 decision 5). */
  async #projectKindsHiddenFrom(input: {
    organizationId: string;
    userId: string | null;
  }): Promise<string[]> {
    const role = input.userId
      ? await this.#dependencies.membership.findOrganizationRole({
          organizationId: input.organizationId,
          userId: input.userId,
        })
      : null;
    return projectKindsHiddenFrom(role);
  }
}

class AuthzApiOrganizationGrantCache implements OrganizationGrantCache {
  static create(authz: AuthzApi): AuthzApiOrganizationGrantCache {
    return new AuthzApiOrganizationGrantCache(authz);
  }

  private constructor(private readonly authz: AuthzApi) {}

  invalidateOrganization(input: { organizationId: string }): Promise<void> {
    return this.authz.invalidateOrganization(input);
  }
}

/** The person behind a caller, as the seat checks name them. */
function planUserOf(by: OrganizationCaller & { name?: string | null }): OrganizationPlanUser {
  return { id: by.id, name: by.name ?? null, email: by.email ?? null };
}
