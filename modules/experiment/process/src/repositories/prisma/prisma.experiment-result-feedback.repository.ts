import { PrismaRepository, skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  ExperimentResultFeedbackRepository,
  ResultFeedbackRow,
  ResultFeedbackWrite,
} from "../experiment-result-feedback.repository.ts";

/** The table this repository owns, and the raw SQL an erasure across projects needs. */
export type ExperimentResultFeedbackDatabase = Pick<
  PrismaClient,
  "experimentResultFeedback" | "$executeRaw"
>;

/** How many rows one erasure statement changes, so no statement holds a large lock. */
export const FEEDBACK_ERASURE_BATCH = 1000;

type StoredFeedback = Omit<ResultFeedbackRow, "verdict" | "createdAt" | "updatedAt"> & {
  verdict: string;
  createdAt: Date;
  updatedAt: Date;
};

const toRow = (row: StoredFeedback): ResultFeedbackRow => ({
  ...row,
  verdict: row.verdict === "up" ? "up" : "down",
  createdAt: row.createdAt.getTime(),
  updatedAt: row.updatedAt.getTime(),
});

/** People's verdicts on stored outputs, in Postgres, with no foreign key to anything. */
export class PrismaExperimentResultFeedbackRepository
  extends PrismaRepository.for("ExperimentResultFeedback")
  implements ExperimentResultFeedbackRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no `$executeRaw`.
  static create({
    prisma,
  }: {
    prisma: ExperimentResultFeedbackDatabase;
  }): PrismaExperimentResultFeedbackRepository {
    return new PrismaExperimentResultFeedbackRepository(prisma);
  }

  private constructor(private readonly database: ExperimentResultFeedbackDatabase) {
    super(database);
  }

  async upsert(input: ResultFeedbackWrite): Promise<ResultFeedbackRow> {
    const { projectId, experimentId, resultKey, userId, ...changeable } = input;
    const row = await this.database.experimentResultFeedback.upsert({
      where: {
        projectId_experimentId_resultKey_userId: { projectId, experimentId, resultKey, userId },
      },
      create: { ...input, comment: input.comment ?? null, category: input.category ?? null },
      update: {
        runId: changeable.runId,
        rowIndex: changeable.rowIndex,
        targetId: changeable.targetId,
        traceId: changeable.traceId,
        verdict: changeable.verdict,
        // Undefined leaves the stored comment alone.
        comment: changeable.comment,
        category: changeable.category,
      },
    });
    return toRow(row);
  }

  async removeOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean> {
    const { count } = await this.database.experimentResultFeedback.deleteMany({ where: input });
    return count > 0;
  }

  async hasOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean> {
    const row = await this.database.experimentResultFeedback.findFirst({
      where: input,
      select: { id: true },
    });
    return row !== null;
  }

  async findOfExperiment(input: {
    projectId: string;
    experimentId: string;
    limit: number;
  }): Promise<ResultFeedbackRow[]> {
    const rows = await this.database.experimentResultFeedback.findMany({
      where: { projectId: input.projectId, experimentId: input.experimentId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: input.limit,
    });
    return rows.map(toRow);
  }

  async deleteOfTraces(input: { projectId: string; traceIds: readonly string[] }): Promise<void> {
    if (input.traceIds.length === 0) return;
    await this.database.experimentResultFeedback.deleteMany({
      where: { projectId: input.projectId, traceId: { in: [...input.traceIds] } },
    });
  }

  async deleteOfProject({ projectId }: { projectId: string }): Promise<void> {
    await untilNoneLeft(async () => {
      const { count } = await this.database.experimentResultFeedback.deleteMany({
        where: { projectId },
        limit: FEEDBACK_ERASURE_BATCH,
      });
      return count;
    });
  }

  async forgetAuthor({ userId }: { userId: string }): Promise<void> {
    await untilNoneLeft(
      () => this.database.$executeRaw`${skipTenantCheck({
        // An erased person's name goes from their verdicts in every project.
        SKIP_TENANT_CHECK: true,
      })}
        UPDATE "ExperimentResultFeedback" SET "userId" = NULL
         WHERE "id" IN (
           SELECT "id" FROM "ExperimentResultFeedback"
            WHERE "userId" = ${userId} LIMIT ${FEEDBACK_ERASURE_BATCH}
         )`,
    );
  }
}

/** Repeats a batch until it changes nothing; a retry after a failure goes on from what is left. */
async function untilNoneLeft(batch: () => Promise<number>): Promise<void> {
  while ((await batch()) > 0);
}
