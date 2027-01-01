import {
  AnnotationCorrectionExistsError,
  AnnotationNotFoundError,
  annotationSchema,
  projectionAnnotationSchema,
  storedAnnotationCorrectionSchema,
  type Annotation,
  type AnnotationByIdInput,
  type CreateAnnotationInput,
  type DeleteAnnotationInput,
  type ListAnnotationsInput,
  type ListProjectionAnnotationsInput,
  type ProjectionAnnotation,
  type UpdateAnnotationInput,
} from "@langwatch/annotation-contract";
import { PrismaRepository, type PrismaModelClient } from "@langwatch/prisma-client";
import { isRecordNotFoundError } from "@langwatch/prisma-client/errors";
import {
  Prisma,
  type PrismaClient,
  type Annotation as AnnotationRow,
} from "@langwatch/prisma-client/generated";

import type { AnnotationRepository, EraseTracesInput } from "../annotation.repository.ts";

const annotationSelect = {
  id: true,
  projectId: true,
  traceId: true,
  comment: true,
  isThumbsUp: true,
  userId: true,
  email: true,
  scoreOptions: true,
  expectedOutput: true,
  anchorKind: true,
  anchorId: true,
  anchorPath: true,
  correction: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * The trace projections read only the columns the projection DSL exposes plus
 * the anchor. Selecting the whole row and handing it to the strict projection
 * schema is what made `listForProjection` throw on every call.
 */
const projectionAnnotationSelect = {
  id: true,
  traceId: true,
  isThumbsUp: true,
  comment: true,
  expectedOutput: true,
  scoreOptions: true,
  createdAt: true,
  anchorKind: true,
  anchorId: true,
  anchorPath: true,
} as const;

function parseRow(row: AnnotationRow): Annotation {
  return annotationSchema.parse({
    ...row,
    scoreOptions: row.scoreOptions ?? {},
    correction: storedAnnotationCorrectionSchema.parse(row.correction),
  });
}

function parseProjectionRow(
  row: Prisma.AnnotationGetPayload<{ select: typeof projectionAnnotationSelect }>,
): ProjectionAnnotation {
  return projectionAnnotationSchema.parse({
    ...row,
    scoreOptions: row.scoreOptions ?? {},
  });
}

export type AnnotationDatabase = PrismaModelClient<"Annotation"> &
  Pick<PrismaClient, "$transaction">;

export class PrismaAnnotationRepository
  extends PrismaRepository.transactionalFor("Annotation")
  implements AnnotationRepository
{
  static readonly create = this.factory((prisma) => new PrismaAnnotationRepository(prisma));

  create(input: CreateAnnotationInput): Promise<Annotation> {
    if (!input.correction || !input.userId) return this.#insert(this.prisma, input);
    return this.serializableTransaction(async (db) => {
      await this.#assertAvailable(db, input);
      return this.#insert(db, input);
    });
  }

  async #insert(
    db: PrismaModelClient<"Annotation">,
    input: CreateAnnotationInput,
  ): Promise<Annotation> {
    const row = await db.annotation.create({
      data: {
        id: input.id,
        projectId: input.projectId,
        traceId: input.traceId,
        userId: input.userId,
        email: input.email,
        comment: input.comment,
        isThumbsUp: input.isThumbsUp,
        scoreOptions: input.scoreOptions,
        expectedOutput: input.expectedOutput,
        anchorKind: input.anchorKind ?? null,
        anchorId: input.anchorId ?? null,
        anchorPath: input.anchorPath ?? null,
        ...(input.correction ? { correction: input.correction } : {}),
      },
      select: annotationSelect,
    });

    return parseRow(row);
  }

  /** Serializable isolation also protects the gap when both first saves find no row. */
  async #assertAvailable(
    db: PrismaModelClient<"Annotation">,
    target: Pick<AnnotationRow, "projectId" | "traceId"> &
      Partial<Pick<AnnotationRow, "userId" | "anchorKind" | "anchorId">>,
  ): Promise<void> {
    const { projectId, traceId, userId, anchorKind, anchorId } = target;
    if (!userId || anchorKind !== "evaluation" || !anchorId) return;
    const existing = await db.annotation.findFirst({
      where: {
        projectId,
        traceId,
        userId,
        anchorKind,
        anchorId,
        correction: { not: Prisma.AnyNull },
      },
      select: { id: true },
    });
    if (existing) throw new AnnotationCorrectionExistsError();
  }

  async update(input: UpdateAnnotationInput): Promise<Annotation> {
    if (!input.correction) return this.#update(this.prisma, input);
    return this.serializableTransaction(async (db) => {
      const current = await db.annotation.findFirst({
        where: {
          id: input.id,
          projectId: input.projectId,
          ...(input.traceId === void 0 ? {} : { traceId: input.traceId }),
        },
        select: {
          projectId: true,
          traceId: true,
          userId: true,
          anchorKind: true,
          anchorId: true,
          correction: true,
        },
      });
      if (!current) throw new AnnotationNotFoundError(input.id);
      if (!current.correction) await this.#assertAvailable(db, current);
      return this.#update(db, input);
    });
  }

  async #update(
    db: PrismaModelClient<"Annotation">,
    input: UpdateAnnotationInput,
  ): Promise<Annotation> {
    try {
      const row = await db.annotation.update({
        where: {
          id: input.id,
          projectId: input.projectId,
          ...(input.traceId === void 0 ? {} : { traceId: input.traceId }),
        },
        data: {
          comment: input.comment,
          isThumbsUp: input.isThumbsUp,
          ...(input.email === void 0 ? {} : { email: input.email }),
          ...(input.scoreOptions === void 0 ? {} : { scoreOptions: input.scoreOptions }),
          ...(input.expectedOutput === void 0 ? {} : { expectedOutput: input.expectedOutput }),
          ...(input.correction === void 0 ? {} : { correction: input.correction ?? Prisma.DbNull }),
        },
        select: annotationSelect,
      });

      return parseRow(row);
    } catch (error) {
      if (isRecordNotFoundError(error)) throw new AnnotationNotFoundError(input.id);

      throw error;
    }
  }

  async eraseTraces({ projectId, traceIds }: EraseTracesInput): Promise<number> {
    if (traceIds.length === 0) return 0;
    const result = await this.prisma.annotation.deleteMany({
      where: { projectId, traceId: { in: [...traceIds] } },
    });
    return result.count;
  }

  async delete(input: DeleteAnnotationInput): Promise<Annotation> {
    try {
      const row = await this.prisma.annotation.delete({
        where: { id: input.id, projectId: input.projectId },
        select: annotationSelect,
      });

      return parseRow(row);
    } catch (error) {
      if (isRecordNotFoundError(error)) throw new AnnotationNotFoundError(input.id);

      throw error;
    }
  }

  async findById(input: AnnotationByIdInput): Promise<Annotation> {
    const row = await this.prisma.annotation.findFirst({
      where: { id: input.id, projectId: input.projectId },
      select: annotationSelect,
    });

    if (!row) throw new AnnotationNotFoundError(input.id);

    return parseRow(row);
  }

  async findAll(input: ListAnnotationsInput): Promise<Annotation[]> {
    const rows = await this.prisma.annotation.findMany({
      where: {
        projectId: input.projectId,
        ...(input.traceIds ? { traceId: { in: input.traceIds } } : {}),
        ...(input.anchor === "trace" ? { anchorKind: null } : {}),
        ...(input.startDate || input.endDate
          ? { createdAt: { gte: input.startDate, lte: input.endDate } }
          : {}),
        // Under AND, so its anchor is asked beside the one above and does not replace it.
        ...(input.isCorrection
          ? { AND: [{ anchorKind: "evaluation", correction: { not: Prisma.AnyNull } }] }
          : {}),
      },
      ...(input.order === void 0 ? {} : { orderBy: { createdAt: input.order } }),
      ...(input.limit === void 0 ? {} : { take: input.limit }),
      select: annotationSelect,
    });

    return rows.map(parseRow);
  }

  async findForProjection(input: ListProjectionAnnotationsInput): Promise<ProjectionAnnotation[]> {
    const rows = await this.prisma.annotation.findMany({
      where: {
        projectId: input.projectId,
        traceId: { in: input.traceIds },
        ...(input.anchor === "trace" ? { anchorKind: null } : {}),
      },
      orderBy: { createdAt: "asc" },
      select: projectionAnnotationSelect,
    });

    return rows.map(parseProjectionRow);
  }
}
