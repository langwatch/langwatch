import type { PrivateRouteVariable } from "@langwatch/clickhouse-client";

import type { OrganizationRepositories } from "../organization.repositories.ts";
import { PrivateClickHouseRoutesRepository } from "../private-clickhouse-routes.repository.ts";
import { PrivateS3AccountsRepository } from "../private-s3-accounts.repository.ts";
import { MemoryBannedEmailDomainRepository } from "./memory.banned-email-domain.repository.ts";
import { MemoryGroupRepository } from "./memory.group.repository.ts";
import { MemoryOrganizationAccessNoticeRepository } from "./memory.organization-access-notice.repository.ts";
import { MemoryOrganizationDeparturesRepository } from "./memory.organization-departures.repository.ts";
import { MemoryOrganizationInviteRateLimitRepository } from "./memory.organization-invite-rate-limit.repository.ts";
import { MemoryOrganizationInviteRepository } from "./memory.organization-invite.repository.ts";
import { MemoryOrganizationMembershipRepository } from "./memory.organization-membership.repository.ts";
import { MemoryOrganizationSeatPeakRepository } from "./memory.organization-seat-peak.repository.ts";
import { MemoryOrganizationSeatRepository } from "./memory.organization-seat.repository.ts";
import { MemoryOrganizationUserDirectoryRepository } from "./memory.organization-user-directory.repository.ts";
import { MemoryOrganizationDatabase } from "./memory.organization.database.ts";
import { MemoryOrganizationRepository } from "./memory.organization.repository.ts";
import { MemoryOverseerAccessRequestRepository } from "./memory.overseer-access-request.repository.ts";
import { MemoryPendingSeatRoleChangeRepository } from "./memory.pending-seat-role-change.repository.ts";
import { MemoryPersonalTeamScopeRepository } from "./memory.personal-team-scope.repository.ts";
import { MemoryPlacementPreparationRepository } from "./memory.placement-preparation.repository.ts";
import { MemoryPlacementRepository } from "./memory.placement.repository.ts";
import { MemoryPlusAddressDecisionClaimRepository } from "./memory.plus-address-decision-claim.repository.ts";
import { MemoryPlusAddressDomainRepository } from "./memory.plus-address-domain.repository.ts";
import { MemoryScopeGraphRepository } from "./memory.scope-graph.repository.ts";
import { MemorySeatApprovalPaymentRepository } from "./memory.seat-approval-payment.repository.ts";
import { MemorySeatHoldRepository } from "./memory.seat-hold.repository.ts";
import { MemorySeatRequestRepository } from "./memory.seat-request.repository.ts";
import { MemorySignUpAttemptRepository } from "./memory.sign-up-attempt.repository.ts";
import { MemorySignUpCardRepository } from "./memory.sign-up-card.repository.ts";
import { MemorySignUpPolicyRepository } from "./memory.sign-up-policy.repository.ts";
import { MemorySignUpReviewRepository } from "./memory.sign-up-review.repository.ts";
import { MemoryTeamRepository } from "./memory.team.repository.ts";

/**
 * The memory-backed provider: one shared database for organization, team,
 * group, membership and invitations. The grant ledger is ignored (no AuthZ peer to write
 * through), so `OrganizationUser.role`/`TeamUser.role` are the whole answer. Rows are plaintext.
 */
export const MemoryOrganizationRepositories = {
  requires: [] as const,
  create: (): OrganizationRepositories =>
    memoryOrganizationRepositories({ memory: MemoryOrganizationDatabase.create() }),
};

/** The memory registry over one given database, so a suite can seed rows the module only reads. */
export function memoryOrganizationRepositories({
  memory,
}: {
  memory: MemoryOrganizationDatabase;
}): OrganizationRepositories {
  return {
    organization: MemoryOrganizationRepository.create({ memory }),
    team: MemoryTeamRepository.create({ memory }),
    group: MemoryGroupRepository.create({ memory }),
    membership: () => MemoryOrganizationMembershipRepository.create({ memory }),
    personalTeamScope: MemoryPersonalTeamScopeRepository.create({ memory }),
    scopeGraph: MemoryScopeGraphRepository.create({ memory }),
    signUpPolicy: MemorySignUpPolicyRepository.create({ memory }),
    bannedEmailDomains: MemoryBannedEmailDomainRepository.create(),
    signUpAttempts: MemorySignUpAttemptRepository.create(),
    signUpCards: MemorySignUpCardRepository.create(),
    signUpReviews: MemorySignUpReviewRepository.create(),
    plusAddressDomains: MemoryPlusAddressDomainRepository.create(),
    plusAddressDecisionClaims: MemoryPlusAddressDecisionClaimRepository.create(),
    inviteRateLimit: MemoryOrganizationInviteRateLimitRepository.create(),
    pendingSeatRoleChanges: MemoryPendingSeatRoleChangeRepository.create(),
    seatApprovalPayments: MemorySeatApprovalPaymentRepository.create(),
    invite: MemoryOrganizationInviteRepository.create({ memory }),
    seats: MemoryOrganizationSeatRepository.create({ memory }),
    departures: MemoryOrganizationDeparturesRepository.create({ memory }),
    seatPeak: MemoryOrganizationSeatPeakRepository.create(),
    userDirectory: MemoryOrganizationUserDirectoryRepository.create({ memory }),
    privateClickHouseRoutes: new MemoryPrivateClickHouseRoutesRepository(),
    privateS3Accounts: new MemoryPrivateS3AccountsRepository(),
    placements: MemoryPlacementRepository.create(),
    placementPreparations: MemoryPlacementPreparationRepository.create(),
    seatHolds: MemorySeatHoldRepository.create({ memory }),
    seatRequests: MemorySeatRequestRepository.create(),
    overseerAccessRequests: MemoryOverseerAccessRequestRepository.create(),
    accessNotices: MemoryOrganizationAccessNoticeRepository.create(),
  };
}

/** A memory process holds no ClickHouse, so no organization is privately routed. */
class MemoryPrivateClickHouseRoutesRepository extends PrivateClickHouseRoutesRepository {
  findRouteVariables(): readonly PrivateRouteVariable[] {
    return [];
  }
}

/** The memory object-storage twin names no private S3 account. */
class MemoryPrivateS3AccountsRepository extends PrivateS3AccountsRepository {
  findAccountVariables(): readonly PrivateRouteVariable[] {
    return [];
  }
}
