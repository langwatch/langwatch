import { prismaRepositories } from "@langwatch/prisma-client";

import type { EvaluatorRepositories } from "../evaluator.repositories.ts";
import { PrismaEvaluatorRepository } from "./prisma.evaluator.repository.ts";
import { PrismaUpgradeHistoryRepository } from "./prisma.upgrade-history.repository.ts";

const claimedEvaluatorRepositories = prismaRepositories({
  evaluators: PrismaEvaluatorRepository,
});

/** The claimed evaluator rows, and the upgrade ledger read through the framework's reader. */
export const PostgresEvaluatorRepositories = {
  ...claimedEvaluatorRepositories,
  create: (
    members: Parameters<typeof claimedEvaluatorRepositories.create>[0],
  ): EvaluatorRepositories => ({
    ...claimedEvaluatorRepositories.create(members),
    upgradeHistory: PrismaUpgradeHistoryRepository.create({ prisma: members.prisma }),
  }),
};
