import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../topic-default-evaluation.repository.ts";

export type TopicDefaultEvaluationDatabase = Pick<
  PrismaClient,
  "topicDefaultEvaluation" | "$executeRaw"
>;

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

  async save(row: TopicDefaultEvaluationRow): Promise<boolean> {
    const data = {
      evaluatorId: row.evaluatorId,
      monitorId: row.monitorId,
      backfillAfter: row.backfillAfter,
      movedAt: row.movedAtMs === null ? null : new Date(row.movedAtMs),
    };
    // `isMoveRowWriteAllowed` in raw SQL, since Prisma's updateMany may read the ids first and
    // drop the condition. Postgres re-checks this WHERE on the locked row.
    const keepsMonitor = row.monitorId !== null;
    const finishes = row.movedAtMs !== null;
    const updated = await this.prisma.$executeRaw`
      UPDATE "TopicDefaultEvaluation"
      SET "monitorId" = ${data.monitorId}, "backfillAfter" = ${data.backfillAfter},
        "movedAt" = ${data.movedAt}, "updatedAt" = NOW()
      WHERE "projectId" = ${row.projectId}
        AND "evaluatorId" = ${row.evaluatorId}
        AND "movedAt" IS NULL
        AND CASE
          WHEN ${keepsMonitor} THEN ("monitorId" IS NULL OR "monitorId" = ${row.monitorId})
          WHEN ${finishes} THEN TRUE
          ELSE "monitorId" IS NULL
        END
    `;
    if (updated > 0) return true;
    const created = await this.prisma.topicDefaultEvaluation.createMany({
      data: [{ projectId: row.projectId, ...data }],
      skipDuplicates: true,
    });
    return created.count > 0;
  }
}
