import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../topic-default-evaluation.repository.ts";

export type TopicDefaultEvaluationDatabase = Pick<PrismaClient, "topicDefaultEvaluation">;

/** Prisma-backed {@link TopicDefaultEvaluationRepository}. */
export class PrismaTopicDefaultEvaluationRepository implements TopicDefaultEvaluationRepository {
  private constructor(private readonly prisma: TopicDefaultEvaluationDatabase) {}

  static create(options: {
    database: TopicDefaultEvaluationDatabase;
  }): PrismaTopicDefaultEvaluationRepository {
    return new PrismaTopicDefaultEvaluationRepository(options.database);
  }

  async find(input: { projectId: string }): Promise<TopicDefaultEvaluationRow | null> {
    const row = await this.prisma.topicDefaultEvaluation.findUnique({
      where: { projectId: input.projectId },
    });
    if (!row) return null;
    return {
      projectId: row.projectId,
      evaluatorId: row.evaluatorId,
      monitorId: row.monitorId,
      backfillAfter: row.backfillAfter,
      movedAtMs: row.movedAt?.getTime() ?? null,
    };
  }

  async save(row: TopicDefaultEvaluationRow): Promise<void> {
    const data = {
      evaluatorId: row.evaluatorId,
      monitorId: row.monitorId,
      backfillAfter: row.backfillAfter,
      movedAt: row.movedAtMs === null ? null : new Date(row.movedAtMs),
    };
    await this.prisma.topicDefaultEvaluation.upsert({
      where: { projectId: row.projectId },
      create: { projectId: row.projectId, ...data },
      update: data,
    });
  }
}
