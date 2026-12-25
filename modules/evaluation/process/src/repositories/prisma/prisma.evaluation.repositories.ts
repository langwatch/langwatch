import { prismaRepositories } from "@langwatch/prisma-client";

import { PrismaEvaluationBackfillRepository } from "./prisma.evaluation-backfill.repository.ts";
import { PrismaEvaluationBatchWindowRepository } from "./prisma.evaluation-batch-window.repository.ts";
import { PrismaEvaluationCostRepository } from "./prisma.evaluation-cost.repository.ts";

export const PostgresEvaluationRepositories = prismaRepositories({
  costs: PrismaEvaluationCostRepository,
  batchWindows: PrismaEvaluationBatchWindowRepository,
  backfills: PrismaEvaluationBackfillRepository,
});
