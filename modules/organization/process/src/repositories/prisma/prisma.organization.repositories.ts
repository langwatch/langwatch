import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { OrganizationRepositories } from "../organization.repositories.ts";
import type { OrganizationSettingsCipher } from "../organization.repository.ts";
import { PrismaBannedEmailDomainRepository } from "./prisma.banned-email-domain.repository.ts";
import { PrismaGroupRepository } from "./prisma.group.repository.ts";
import { PrismaOrganizationAccessNoticeRepository } from "./prisma.organization-access-notice.repository.ts";
import { PrismaOrganizationInviteRepository } from "./prisma.organization-invite.repository.ts";
import { PrismaOrganizationMembershipRepository } from "./prisma.organization-membership.repository.ts";
import { PrismaOrganizationSeatPeakRepository } from "./prisma.organization-seat-peak.repository.ts";
import { PrismaOrganizationSeatRepository } from "./prisma.organization-seat.repository.ts";
import { PrismaOrganizationUserDirectoryRepository } from "./prisma.organization-user-directory.repository.ts";
import { PrismaOrganizationRepository } from "./prisma.organization.repository.ts";
import { PrismaOverseerAccessRequestRepository } from "./prisma.overseer-access-request.repository.ts";
import { PrismaPersonalTeamScopeRepository } from "./prisma.personal-team-scope.repository.ts";
import { PrismaPlacementPreparationRepository } from "./prisma.placement-preparation.repository.ts";
import { PrismaPlusAddressDomainRepository } from "./prisma.plus-address-domain.repository.ts";
import { PrismaScopeGraphRepository } from "./prisma.scope-graph.repository.ts";
import { PrismaSeatHoldRepository } from "./prisma.seat-hold.repository.ts";
import { PrismaSeatRequestRepository } from "./prisma.seat-request.repository.ts";
import { PrismaSignUpAttemptRepository } from "./prisma.sign-up-attempt.repository.ts";
import { PrismaSignUpCardRepository } from "./prisma.sign-up-card.repository.ts";
import { PrismaSignUpPolicyRepository } from "./prisma.sign-up-policy.repository.ts";
import { PrismaSignUpReviewRepository } from "./prisma.sign-up-review.repository.ts";
import { PrismaTeamRepository } from "./prisma.team.repository.ts";

/** The organization's Postgres rows; the stored S3 settings are sealed and opened by the cipher. */
export const PostgresOrganizationRepositories = {
  requires: ["prisma", "encryption"] as const,
  create: ({
    prisma,
    encryption,
  }: {
    prisma: PrismaClient;
    encryption: OrganizationSettingsCipher;
  }): Omit<
    OrganizationRepositories,
    | "inviteRateLimit"
    | "pendingSeatRoleChanges"
    | "seatApprovalPayments"
    | "plusAddressDecisionClaims"
    | "privateClickHouseRoutes"
    | "privateS3Accounts"
    | "placements"
    | "departures"
  > => ({
    organization: PrismaOrganizationRepository.create({ database: prisma, cipher: encryption }),
    team: PrismaTeamRepository.create(prisma),
    group: PrismaGroupRepository.create(prisma),
    membership: (grants) =>
      PrismaOrganizationMembershipRepository.create({
        database: prisma,
        grants,
        cipher: encryption,
      }),
    personalTeamScope: PrismaPersonalTeamScopeRepository.bindReader(prisma),
    scopeGraph: PrismaScopeGraphRepository.create(prisma),
    signUpPolicy: PrismaSignUpPolicyRepository.create(prisma),
    bannedEmailDomains: PrismaBannedEmailDomainRepository.create(prisma),
    signUpAttempts: PrismaSignUpAttemptRepository.create(prisma),
    signUpCards: PrismaSignUpCardRepository.create(prisma),
    signUpReviews: PrismaSignUpReviewRepository.create(prisma),
    plusAddressDomains: PrismaPlusAddressDomainRepository.create(prisma),
    invite: PrismaOrganizationInviteRepository.create({ database: prisma }),
    seats: PrismaOrganizationSeatRepository.create(prisma),
    seatPeak: PrismaOrganizationSeatPeakRepository.create(prisma),
    userDirectory: PrismaOrganizationUserDirectoryRepository.create(prisma),
    seatHolds: PrismaSeatHoldRepository.create(prisma),
    placementPreparations: PrismaPlacementPreparationRepository.create(prisma),
    seatRequests: PrismaSeatRequestRepository.create(prisma),
    overseerAccessRequests: PrismaOverseerAccessRequestRepository.create(prisma),
    accessNotices: PrismaOrganizationAccessNoticeRepository.create(prisma),
  }),
};
