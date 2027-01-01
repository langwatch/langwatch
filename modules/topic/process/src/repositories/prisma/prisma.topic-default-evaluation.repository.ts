import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  TopicDefaultEvaluationDraft,
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
  TopicDefaultEvaluationSave,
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
      monitorCreated: row.monitorCreated,
      backfillAfter: row.backfillAfter,
      movedAtMs: row.movedAt?.getTime() ?? null,
      version: row.version,
    };
  }

  async create(row: TopicDefaultEvaluationDraft): Promise<boolean> {
    const created = await this.prisma.topicDefaultEvaluation.createMany({
      data: [
        {
          projectId: row.projectId,
          evaluatorId: row.evaluatorId,
          monitorId: row.monitorId,
          monitorCreated: row.monitorCreated,
          backfillAfter: row.backfillAfter,
          movedAt: row.movedAtMs === null ? null : new Date(row.movedAtMs),
          version: 0,
        },
      ],
      skipDuplicates: true,
    });
    return created.count > 0;
  }

  async save(row: TopicDefaultEvaluationRow): Promise<TopicDefaultEvaluationSave> {
    const movedAt = row.movedAtMs === null ? null : new Date(row.movedAtMs);
    // Raw SQL, since Prisma's updateMany may read the ids first and drop the version condition.
    // Postgres re-checks this WHERE on the locked row, so of two writes on one version one lands.
    const updated = await this.prisma.$executeRaw`
      UPDATE "TopicDefaultEvaluation"
      SET "evaluatorId" = ${row.evaluatorId}, "monitorId" = ${row.monitorId}, "monitorCreated" = ${row.monitorCreated},
        "backfillAfter" = ${row.backfillAfter},
        "movedAt" = ${movedAt}, "version" = "version" + 1, "updatedAt" = NOW()
      WHERE "projectId" = ${row.projectId}
        AND "version" = ${row.version}
    `;
    if (updated === 0) return { saved: false };
    return { saved: true, row: { ...row, version: row.version + 1 } };
  }

  async findProjectIdsPage(input: { afterId: string | null; take: number }): Promise<string[]> {
    const rows = await this.prisma.topicDefaultEvaluation.findMany({
      where: { projectId: { gt: input.afterId ?? "" } },
      select: { projectId: true },
      orderBy: { projectId: "asc" },
      take: input.take,
    });
    return rows.map(({ projectId }) => projectId);
  }
}
