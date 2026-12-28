import { prismaRepositories } from "@langwatch/prisma-client";

import type { DataPrivacyRepositories } from "../data-privacy.repositories.ts";
import { PrismaDataPrivacyDirectoryRepository } from "./prisma.data-privacy-directory.repository.ts";
import { PrismaDataPrivacyProjectScopeRepository } from "./prisma.data-privacy-project-scope.repository.ts";
import { PrismaDataPrivacyPolicyRepository } from "./prisma.data-privacy.repository.ts";
import { PrismaPiiModelFinancingRepository } from "./prisma.pii-model-financing.repository.ts";
import { PrismaPiiRedactionOutcomeRepository } from "./prisma.pii-redaction-outcome.repository.ts";
import { PrismaPiiRedactionSpendTotalRepository } from "./prisma.pii-redaction-spend-total.repository.ts";
import { PrismaPiiRedactionUsageBillingRepository } from "./prisma.pii-redaction-usage-billing.repository.ts";

const policyRepositories = prismaRepositories({
  policies: PrismaDataPrivacyPolicyRepository,
  spendTotals: PrismaPiiRedactionSpendTotalRepository,
  usageBilling: PrismaPiiRedactionUsageBillingRepository,
});

/**
 * The policy rows data-privacy owns, plus the directory and project placement it reads over the
 * same Prisma store: neither claims a table (Alex, 2026-09-28; placement through shares, R40).
 */
export const PostgresDataPrivacyRepositories = {
  ...policyRepositories,
  create: (
    input: Parameters<typeof policyRepositories.create>[0],
  ): Omit<DataPrivacyRepositories, "pieceAnswers" | "dailySpend" | "readAroundCounts"> => ({
    ...policyRepositories.create(input),
    directory: PrismaDataPrivacyDirectoryRepository.create(input.prisma),
    projectScopes: PrismaDataPrivacyProjectScopeRepository.create(input.prisma),
    financing: PrismaPiiModelFinancingRepository.create({ prisma: input.prisma }),
    outcomes: PrismaPiiRedactionOutcomeRepository.create({ prisma: input.prisma }),
  }),
};
