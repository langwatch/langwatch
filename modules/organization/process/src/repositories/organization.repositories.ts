import type { AuthzGrantsService } from "@langwatch/authz-contract";

import type { PersonalTeamScopeReader } from "../features/personal-workspace/services/personal-team-scope.service.ts";
import type { OrganizationScopeGraphReader } from "../services/organization-scope-graph.service.ts";
import type { BannedEmailDomainRepository } from "./banned-email-domain.repository.ts";
import type { GroupRepository } from "./group.repository.ts";
import type { OrganizationAccessNoticeRepository } from "./organization-access-notice.repository.ts";
import type { OrganizationDeparturesRepository } from "./organization-departures.repository.ts";
import type { OrganizationInviteRateLimitRepository } from "./organization-invite-rate-limit.repository.ts";
import type { OrganizationInviteRepository } from "./organization-invite.repository.ts";
import type { OrganizationMembershipRepository } from "./organization-membership.repository.ts";
import type { OrganizationSeatPeakRepository } from "./organization-seat-peak.repository.ts";
import type { OrganizationSeatRepository } from "./organization-seat.repository.ts";
import type { OrganizationUserDirectoryRepository } from "./organization-user-directory.repository.ts";
import type { OrganizationRepository } from "./organization.repository.ts";
import type { OverseerAccessRequestRepository } from "./overseer-access-request.repository.ts";
import type { PendingSeatRoleChangeRepository } from "./pending-seat-role-change.repository.ts";
import type {
  PlacementPreparationRepository,
  PlacementRepository,
} from "./placement.repository.ts";
import type { PlusAddressDecisionClaimRepository } from "./plus-address-decision-claim.repository.ts";
import type { PlusAddressDomainRepository } from "./plus-address-domain.repository.ts";
import type { PrivateClickHouseRoutesRepository } from "./private-clickhouse-routes.repository.ts";
import type { PrivateS3AccountsRepository } from "./private-s3-accounts.repository.ts";
import type { SeatApprovalPaymentRepository } from "./seat-approval-payment.repository.ts";
import type { SeatHoldRepository } from "./seat-hold.repository.ts";
import type { SeatRequestRepository } from "./seat-request.repository.ts";
import type { SignUpAttemptRepository } from "./sign-up-attempt.repository.ts";
import type { SignUpCardRepository } from "./sign-up-card.repository.ts";
import type { SignUpPolicyRepository } from "./sign-up-policy.repository.ts";
import type { SignUpReviewRepository } from "./sign-up-review.repository.ts";
import type { TeamRepository } from "./team.repository.ts";

/** The rows the organization module owns, chosen once at boot for `OrganizationModule.create`. */
export interface OrganizationRepositories {
  readonly organization: OrganizationRepository;
  readonly team: TeamRepository;
  readonly group: GroupRepository;
  /**
   * Bound at app creation over the AuthZ peer: every accepted seat and role
   * change is a ledger fact (ADR-092), and the ledger is a module dependency,
   * not persistence members, so it is not known when persistence is chosen.
   */
  readonly membership: (grants: AuthzGrantsService) => OrganizationMembershipRepository;
  readonly personalTeamScope: PersonalTeamScopeReader;
  readonly scopeGraph: OrganizationScopeGraphReader;
  /** The installation-wide reads the sign-up policy decides over. */
  readonly signUpPolicy: SignUpPolicyRepository;
  /** The sign-up email domains a platform operator banned (ADR-218). */
  readonly bannedEmailDomains: BannedEmailDomainRepository;
  /** Each sign-up screening's address, name and verdict, by screening id (ADR-223). */
  readonly signUpAttempts: SignUpAttemptRepository;
  readonly signUpCards: SignUpCardRepository;
  /** Whether each account waits on sign-up review, by user id, ids only (ADR-223). */
  readonly signUpReviews: SignUpReviewRepository;
  /** The domains that allow plus-addressed sign-ups (ADR-221). */
  readonly plusAddressDomains: PlusAddressDomainRepository;
  /** The one-use nonces of operators' signed allowlist changes. */
  readonly plusAddressDecisionClaims: PlusAddressDecisionClaimRepository;
  /** The fixed-window counter both invitation throttles spend. */
  readonly inviteRateLimit: OrganizationInviteRateLimitRepository;
  /** Role changes waiting on a seat payment (role-change-seat.feature). */
  readonly pendingSeatRoleChanges: PendingSeatRoleChangeRepository;
  /** The seat payment each approval with a seat waits on (seat-requests.feature). */
  readonly seatApprovalPayments: SeatApprovalPaymentRepository;
  /** The invitations and what an invitation is validated and settled against. */
  readonly invite: OrganizationInviteRepository;
  /** The full, lite and Developer seats an organization holds, as licence and plan count them. */
  readonly seats: OrganizationSeatRepository;
  /** The people removed or disabled, read from the organization's member facts. */
  readonly departures: OrganizationDeparturesRepository;
  /** The monthly seat-peak fold, one row per organization (ADR-002). */
  readonly seatPeak: OrganizationSeatPeakRepository;
  /** The organization's own reads of the people table. */
  readonly userDirectory: OrganizationUserDirectoryRepository;
  /** The private ClickHouse routes and S3 accounts this deployment names, by variable. */
  readonly privateClickHouseRoutes: PrivateClickHouseRoutesRepository;
  readonly privateS3Accounts: PrivateS3AccountsRepository;
  /** The ClickHouse databases many organizations share, one of which a sign-up may start on. */
  readonly placements: PlacementRepository;
  readonly placementPreparations: PlacementPreparationRepository;
  /** Full seats still counted after a removal, until 30 days after they were taken. */
  readonly seatHolds: SeatHoldRepository;
  /** Seat requests, one row per organization and address. */
  readonly seatRequests: SeatRequestRepository;
  /** Each organization's request for overseer access (overseer-access-request.feature). */
  readonly overseerAccessRequests: OverseerAccessRequestRepository;
  /** The mail outbox for seat requests and refused sign-ins. */
  readonly accessNotices: OrganizationAccessNoticeRepository;
}
