import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";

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
    await this.prisma.$transaction(async (tx) => {
      await lockEvaluation(tx, input);
      await tx.evaluationTopic.deleteMany({
        where: { projectId: input.projectId, monitorId: input.monitorId },
      });
      await tx.evaluationTopic.createMany({ data: rowsOf(input) });
    });
  }

  async seedIfEmpty(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<number> {
    if (input.topics.length === 0) return 0;
    return this.prisma.$transaction(async (tx) => {
      await lockEvaluation(tx, input);
      const kept = await tx.evaluationTopic.count({
        where: { projectId: input.projectId, monitorId: input.monitorId },
      });
      if (kept > 0) return 0;
      await tx.evaluationTopic.createMany({ data: rowsOf(input) });
      return input.topics.length;
    });
  }

  async addForEvaluation(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<void> {
    if (input.topics.length === 0) return;
    await this.prisma.$transaction(async (tx) => {
      await lockEvaluation(tx, input);
      await tx.evaluationTopic.createMany({ data: rowsOf(input) });
    });
  }
}

/** Every write to one evaluation's topic set queues on this lock, so a check-then-write holds. */
async function lockEvaluation(
  tx: Prisma.TransactionClient,
  input: { projectId: string; monitorId: string },
): Promise<void> {
  const key = `evaluation-topic:${input.projectId}:${input.monitorId}`;
  await tx.$executeRaw`${skipTenantCheck({
    // A lock, not a read; its key is scoped to one project's evaluation.
    SKIP_TENANT_CHECK: true,
  })}SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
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
