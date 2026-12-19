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
    // The where clause is `isMoveRowWriteAllowed`; a missing row is created, an existing one kept.
    const updated = await this.prisma.topicDefaultEvaluation.updateMany({
      where: { projectId: row.projectId, movedAt: null, ...monitorGuardOf(row) },
      data,
    });
    if (updated.count > 0) return;
    await this.prisma.topicDefaultEvaluation.createMany({
      data: [{ projectId: row.projectId, ...data }],
      skipDuplicates: true,
    });
  }
}

/** The saved evaluation id a write may land on: none, or its own; any when it finishes the move. */
function monitorGuardOf(row: TopicDefaultEvaluationRow) {
  if (row.monitorId !== null) {
    return { OR: [{ monitorId: null }, { monitorId: row.monitorId }] };
  }
  return row.movedAtMs === null ? { monitorId: null } : {};
}
