// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { BillingPostgresRepositories } from "../billing.repositories.ts";
import { PrismaBillingOrganizationRepository } from "./prisma.billing-account-facts.repository.ts";
import { PrismaBillingCheckpointRepository } from "./prisma.billing-checkpoint.repository.ts";
import { PrismaBillingContractBudgetRepository } from "./prisma.billing-contract-budget.repository.ts";
import { PrismaBillingProjectDirectoryRepository } from "./prisma.billing-project-directory.repository.ts";
import { PrismaBillingReportOrganizationRepository } from "./prisma.billing-report-organization.repository.ts";
import { PrismaBillingWebhookOrganizationRepository } from "./prisma.billing-webhook-organization.repository.ts";
import { PrismaBillingWebhookSubscriptionRepository } from "./prisma.billing-webhook-subscription.repository.ts";
import { PrismaBlockedSeatChangeRepository } from "./prisma.blocked-seat-change.repository.ts";
import { PrismaConnectedBillingRepository } from "./prisma.connected-billing.repository.ts";
import { PrismaCreditAutoTopUpRepository } from "./prisma.credit-auto-top-up.repository.ts";
import { PrismaCreditPaymentFailureNoticeRepository } from "./prisma.credit-payment-failure-notice.repository.ts";
import { PrismaCreditPurchaseRepository } from "./prisma.credit-purchase.repository.ts";
import { PrismaDuplicateSubscriptionsReportRepository } from "./prisma.duplicate-subscriptions-report.repository.ts";
import { PrismaLicenseRenewalClaimRepository } from "./prisma.license-renewal-claim.repository.ts";
import { PrismaOrganizationPricingRepository } from "./prisma.organization-pricing.repository.ts";
import { PrismaOverPlanRepository } from "./prisma.over-plan.repository.ts";
import { PrismaPaymentRecoveryRepository } from "./prisma.payment-recovery.repository.ts";
import { PrismaSeatEventSubscriptionRepository } from "./prisma.seat-event-subscription.repository.ts";
import { PrismaBillingSubscriptionRepository } from "./prisma.subscription.repository.ts";

/**
 * The live tier: every billing row this module owns, read and written
 * through the one tenant-keyed Prisma client the process holds.
 */
export class PostgresBillingRepositories {
  static readonly requires = ["prisma"] as const;

  static create(members: Readonly<{ prisma: PrismaClient }>): BillingPostgresRepositories {
    const { prisma } = members;

    const subscriptions = PrismaBillingSubscriptionRepository.create(prisma);

    return {
      blockedSeatChanges: PrismaBlockedSeatChangeRepository.create(prisma),
      checkpoints: PrismaBillingCheckpointRepository.create(prisma),
      connectedBilling: PrismaConnectedBillingRepository.create(prisma),
      contractBudgets: PrismaBillingContractBudgetRepository.create(prisma),
      creditPurchases: PrismaCreditPurchaseRepository.create(prisma),
      autoTopUps: PrismaCreditAutoTopUpRepository.create(prisma),
      creditPaymentFailureNotices: PrismaCreditPaymentFailureNoticeRepository.create(prisma),
      duplicateSubscriptionsReports: PrismaDuplicateSubscriptionsReportRepository.create({
        database: prisma,
      }),
      licenseRenewalClaims: PrismaLicenseRenewalClaimRepository.create(prisma),
      organizations: PrismaBillingOrganizationRepository.create(prisma),
      organizationPricing: PrismaOrganizationPricingRepository.create(prisma),
      paymentRecovery: PrismaPaymentRecoveryRepository.create(prisma),
      overPlan: PrismaOverPlanRepository.create(prisma),
      projects: PrismaBillingProjectDirectoryRepository.create(prisma),
      reportOrganizations: PrismaBillingReportOrganizationRepository.create(prisma),
      seatEventSubscriptions: PrismaSeatEventSubscriptionRepository.create(prisma),
      subscriptions,
      webhookOrganizations: PrismaBillingWebhookOrganizationRepository.create({ database: prisma }),
      webhookSubscriptions: PrismaBillingWebhookSubscriptionRepository.create({ subscriptions }),
    };
  }
}
