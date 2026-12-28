import type {
  BatchEvaluationEntry,
  BatchEvaluationRecord,
  BatchEvaluationSummary,
} from "@langwatch/dataset-contract";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import type { BatchEvaluationRepository } from "../batch-evaluation.repository.ts";

const prismaJsonInputSchema = z.custom<Prisma.InputJsonValue>((value) => value !== null);

/** The row's data as stored JSON: a field left undefined is absent, as JSON writes it. */
function jsonInput(value: Record<string, unknown>): Prisma.InputJsonValue {
  return prismaJsonInputSchema.parse(z.json().parse(JSON.parse(JSON.stringify(value))));
}

export class PrismaBatchEvaluationRepository
  extends PrismaRepository.for("BatchEvaluation")
  implements BatchEvaluationRepository
{
  static readonly create = this.factory((prisma) => new PrismaBatchEvaluationRepository(prisma));

  async summariseByExperiment(input: { projectId: string }): Promise<BatchEvaluationSummary[]> {
    const grouped = await this.prisma.batchEvaluation.groupBy({
      by: ["experimentId", "datasetSlug"] as const,
      where: { projectId: input.projectId },
      _count: { experimentId: true },
      _sum: { cost: true },
      _avg: { score: true },
    });

    return grouped.map((row) => ({
      experimentId: row.experimentId,
      datasetSlug: row.datasetSlug,
      _count: { experimentId: row._count.experimentId },
      _sum: { cost: row._sum.cost },
      _avg: { score: row._avg.score },
    }));
  }

  async findAllByExperiment(input: {
    projectId: string;
    experimentId: string;
  }): Promise<BatchEvaluationRecord[]> {
    return this.prisma.batchEvaluation.findMany({
      where: { projectId: input.projectId, experimentId: input.experimentId },
      include: { dataset: { select: { id: true, name: true, slug: true } } },
    });
  }

  async create(input: BatchEvaluationEntry): Promise<void> {
    await this.prisma.batchEvaluation.create({ data: { ...input, data: jsonInput(input.data) } });
  }
}
