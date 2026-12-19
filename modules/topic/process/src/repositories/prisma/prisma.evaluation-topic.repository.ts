import { generate } from "@langwatch/ksuid";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  EvaluationTopicRepository,
  EvaluationTopicRow,
  NewEvaluationTopic,
} from "../evaluation-topic.repository.ts";

const EVALUATION_TOPIC_KSUID_RESOURCE = "evaltopic";

export type EvaluationTopicDatabase = Pick<PrismaClient, "$transaction" | "evaluationTopic">;

/** Prisma-backed {@link EvaluationTopicRepository}. */
export class PrismaEvaluationTopicRepository implements EvaluationTopicRepository {
  private constructor(private readonly prisma: EvaluationTopicDatabase) {}

  static create(options: { database: EvaluationTopicDatabase }): PrismaEvaluationTopicRepository {
    return new PrismaEvaluationTopicRepository(options.database);
  }

  async findForEvaluation(input: {
    projectId: string;
    monitorId: string;
  }): Promise<EvaluationTopicRow[]> {
    const rows = await this.prisma.evaluationTopic.findMany({
      where: { projectId: input.projectId, monitorId: input.monitorId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      centroid: row.centroid as number[],
      p95Distance: row.p95Distance,
      embeddingsModel: row.embeddingsModel,
    }));
  }

  async replaceForEvaluation(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.evaluationTopic.deleteMany({
        where: { projectId: input.projectId, monitorId: input.monitorId },
      }),
      this.prisma.evaluationTopic.createMany({ data: rowsOf(input) }),
    ]);
  }

  async addForEvaluation(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<void> {
    if (input.topics.length === 0) return;
    await this.prisma.evaluationTopic.createMany({ data: rowsOf(input) });
  }
}

function rowsOf(input: {
  projectId: string;
  monitorId: string;
  topics: readonly NewEvaluationTopic[];
}) {
  return input.topics.map((topic) => ({
    id: generate(EVALUATION_TOPIC_KSUID_RESOURCE).toString(),
    projectId: input.projectId,
    monitorId: input.monitorId,
    name: topic.name,
    centroid: topic.centroid,
    p95Distance: topic.p95Distance,
    embeddingsModel: topic.embeddingsModel,
  }));
}
