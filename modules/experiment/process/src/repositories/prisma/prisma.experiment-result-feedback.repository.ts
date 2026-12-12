import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type {
  ExperimentResultFeedbackRepository,
  ResultFeedbackRow,
  ResultFeedbackWrite,
} from "../experiment-result-feedback.repository.ts";

/** Only the table this repository owns, so composition names the slice it needs. */
export type ExperimentResultFeedbackDatabase = Pick<PrismaClient, "experimentResultFeedback">;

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
  static readonly create = this.factory(
    (prisma) => new PrismaExperimentResultFeedbackRepository(prisma),
  );

  async upsert(input: ResultFeedbackWrite): Promise<ResultFeedbackRow> {
    const { projectId, experimentId, resultKey, userId, ...changeable } = input;
    const row = await this.prisma.experimentResultFeedback.upsert({
      where: {
        projectId_experimentId_resultKey_userId: { projectId, experimentId, resultKey, userId },
      },
      create: { ...input, comment: input.comment ?? null },
      update: {
        runId: changeable.runId,
        rowIndex: changeable.rowIndex,
        targetId: changeable.targetId,
        traceId: changeable.traceId,
        verdict: changeable.verdict,
        // Undefined leaves the stored comment alone.
        comment: changeable.comment,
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
    const { count } = await this.prisma.experimentResultFeedback.deleteMany({ where: input });
    return count > 0;
  }

  async findOfExperiment(input: {
    projectId: string;
    experimentId: string;
    limit: number;
  }): Promise<ResultFeedbackRow[]> {
    const rows = await this.prisma.experimentResultFeedback.findMany({
      where: { projectId: input.projectId, experimentId: input.experimentId },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: input.limit,
    });
    return rows.map(toRow);
  }

  async deleteOfTraces(input: { projectId: string; traceIds: readonly string[] }): Promise<void> {
    if (input.traceIds.length === 0) return;
    await this.prisma.experimentResultFeedback.deleteMany({
      where: { projectId: input.projectId, traceId: { in: [...input.traceIds] } },
    });
  }
}
