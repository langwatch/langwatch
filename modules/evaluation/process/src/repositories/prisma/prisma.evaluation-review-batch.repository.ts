import { reviewBatchItemSchema, reviewOutcomeSchema } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import { PrismaRepository } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { z } from "zod";

import type {
  EvaluationReviewBatchRepository,
  NewReviewBatch,
  ReviewBatchRecord,
  ReviewRecording,
  StoredReview,
} from "../evaluation-review-batch.repository.ts";

const storedItemsSchema = z.array(reviewBatchItemSchema);
const storedReviewsSchema = z.record(
  z.string(),
  z.object({
    outcome: reviewOutcomeSchema,
    userId: z.string(),
    annotationId: z.string().nullable(),
    at: z.number(),
  }),
);

type ReviewBatchRow = {
  id: string;
  projectId: string;
  monitorId: string;
  evaluatorVersion: number | null;
  items: unknown;
  reviews: unknown;
  createdById: string;
  createdAt: Date;
  closedAt: Date | null;
};

function recordOf(row: ReviewBatchRow): ReviewBatchRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    monitorId: row.monitorId,
    evaluatorVersion: row.evaluatorVersion,
    items: storedItemsSchema.parse(row.items),
    reviews: storedReviewsSchema.parse(row.reviews),
    createdById: row.createdById,
    createdAtMs: row.createdAt.getTime(),
    closedAtMs: row.closedAt?.getTime() ?? null,
  };
}

/** The batch delegate, plus the raw writes that keep what others wrote at the same moment. */
type ReviewBatchDatabase = Pick<PrismaClient, "evaluationReviewBatch" | "$executeRaw">;

export class PrismaEvaluationReviewBatchRepository
  extends PrismaRepository.for("EvaluationReviewBatch")
  implements EvaluationReviewBatchRepository
{
  // Its own create, not `this.factory`: the factory's model-scoped client carries no raw SQL.
  static create({
    prisma,
  }: {
    prisma: ReviewBatchDatabase;
  }): PrismaEvaluationReviewBatchRepository {
    return new PrismaEvaluationReviewBatchRepository(prisma);
  }

  private constructor(private readonly database: ReviewBatchDatabase) {
    super(database);
  }

  async open({ items, createdAtMs, monitorId, ...batch }: NewReviewBatch): Promise<boolean> {
    const { count } = await this.prisma.evaluationReviewBatch.createMany({
      data: [
        {
          ...batch,
          id: generate("reviewbatch").toString(),
          monitorId,
          openMonitorId: monitorId,
          items: [...items],
          createdAt: new Date(createdAtMs),
        },
      ],
      skipDuplicates: true,
    });
    return count === 1;
  }

  async findById(where: { projectId: string; id: string }): Promise<ReviewBatchRecord[]> {
    const { projectId, id } = where;
    const rows = await this.prisma.evaluationReviewBatch.findMany({ where: { projectId, id } });
    return rows.map(recordOf);
  }

  async findOpen({
    projectId,
    monitorId,
  }: {
    projectId: string;
    monitorId: string;
  }): Promise<ReviewBatchRecord[]> {
    const rows = await this.prisma.evaluationReviewBatch.findMany({
      where: { projectId, openMonitorId: monitorId },
    });
    return rows.map(recordOf);
  }

  async findClosed({
    projectId,
    monitorId,
    limit,
  }: {
    projectId: string;
    monitorId: string;
    limit: number;
  }): Promise<ReviewBatchRecord[]> {
    const rows = await this.prisma.evaluationReviewBatch.findMany({
      where: { projectId, monitorId, closedAt: { not: null } },
      orderBy: { closedAt: "desc" },
      take: limit,
    });
    return rows.map(recordOf);
  }

  async recordReview({
    projectId,
    id,
    evaluationId,
    review,
  }: {
    projectId: string;
    id: string;
    evaluationId: string;
    review: StoredReview;
  }): Promise<ReviewRecording> {
    const recorded = JSON.stringify({ [evaluationId]: review });
    const written = await this.database.$executeRaw`
      UPDATE "EvaluationReviewBatch"
      SET "reviews" = "reviews" || ${recorded}::jsonb
      WHERE "projectId" = ${projectId}
        AND "id" = ${id}
        AND "closedAt" IS NULL
        AND (${review.outcome} = 'corrected'
          OR COALESCE("reviews" -> ${evaluationId}::text ->> 'outcome', '') <> 'corrected'
          OR "reviews" -> ${evaluationId}::text ->> 'userId' = ${review.userId})
    `;
    if (written > 0) return "recorded";
    const [batch] = await this.findById({ projectId, id });
    return batch && batch.closedAtMs === null ? "corrected_already" : "closed";
  }

  async close({
    projectId,
    id,
    nowMs,
  }: {
    projectId: string;
    id: string;
    nowMs: number;
  }): Promise<void> {
    await this.database.$executeRaw`
      UPDATE "EvaluationReviewBatch"
      SET "closedAt" = ${new Date(nowMs)}, "openMonitorId" = NULL
      WHERE "projectId" = ${projectId} AND "id" = ${id} AND "closedAt" IS NULL
    `;
  }
}
