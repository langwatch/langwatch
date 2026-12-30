/**
 * Reviewer corrections stored over Prisma; moved unchanged from the application.
 */
import { generate } from "@langwatch/ksuid";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, type Instant } from "@langwatch/time";
import type { TraceEditOverlayPatch } from "@langwatch/trace-contract";

import {
  TraceEditOverlayRepository,
  type TraceEditOverlayRow,
} from "../../features/edit-overlay/repositories/trace-edit-overlay.repository.ts";

/**
 * KSUID prefix for corrections; not imported to avoid dragging browser constants.
 */
const TRACE_EDIT_OVERLAY_KSUID_RESOURCE = "traceedit";

/** Only what an attribution line renders. The row is read on every corrected
 *  trace, so it never carries the rest of the User record. */
const AUTHOR_SELECT = { id: true, name: true, image: true } as const;

const WITH_AUTHORS = {
  createdBy: { select: AUTHOR_SELECT },
  updatedBy: { select: AUTHOR_SELECT },
} as const;

type StoredTraceEditOverlay = Prisma.TraceEditOverlayGetPayload<{
  include: typeof WITH_AUTHORS;
}>;

function toTraceEditOverlayRow(row: StoredTraceEditOverlay): TraceEditOverlayRow {
  return {
    ...row,
    createdAt: fromDate(row.createdAt),
    updatedAt: fromDate(row.updatedAt),
  };
}

/** Prisma's unique-constraint failure, read off the code so it survives a
 *  client instance boundary. */
function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002"
  );
}

export class PrismaTraceEditOverlayRepository extends TraceEditOverlayRepository {
  private constructor(private readonly prisma: PrismaClient) {
    super();
  }

  static create(prisma: PrismaClient): PrismaTraceEditOverlayRepository {
    return new PrismaTraceEditOverlayRepository(prisma);
  }

  async findByProjectAndTrace({
    projectId,
    traceId,
  }: {
    projectId: string;
    traceId: string;
  }): Promise<TraceEditOverlayRow | null> {
    const row = await this.prisma.traceEditOverlay.findUnique({
      where: { projectId_traceId: { projectId, traceId } },
      include: WITH_AUTHORS,
    });

    return row ? toTraceEditOverlayRow(row) : null;
  }

  async findAllByProjectAndTraces({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: string[];
  }): Promise<TraceEditOverlayRow[]> {
    if (traceIds.length === 0) return [];
    const rows = await this.prisma.traceEditOverlay.findMany({
      where: { projectId, traceId: { in: traceIds } },
      include: WITH_AUTHORS,
    });

    return rows.map(toTraceEditOverlayRow);
  }

  /**
   * Two-constraint upsert race: both reviewers insert, loser retries on unique violation.
   */
  async upsert({
    projectId,
    traceId,
    patch,
    userId,
  }: {
    projectId: string;
    traceId: string;
    patch: TraceEditOverlayPatch;
    userId: string | null;
  }): Promise<TraceEditOverlayRow> {
    const stored: Prisma.InputJsonValue = JSON.parse(JSON.stringify(patch));
    try {
      const row = await this.prisma.traceEditOverlay.upsert({
        where: { projectId_traceId: { projectId, traceId } },
        create: {
          id: generate(TRACE_EDIT_OVERLAY_KSUID_RESOURCE).toString(),
          projectId,
          traceId,
          patch: stored,
          createdById: userId,
          updatedById: userId,
        },
        update: {
          patch: stored,
          updatedById: userId,
        },
        include: WITH_AUTHORS,
      });

      return toTraceEditOverlayRow(row);
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;
      const row = await this.prisma.traceEditOverlay.update({
        where: { projectId_traceId: { projectId, traceId } },
        data: { patch: stored, updatedById: userId },
        include: WITH_AUTHORS,
      });

      return toTraceEditOverlayRow(row);
    }
  }

  async delete({ projectId, traceId }: { projectId: string; traceId: string }): Promise<void> {
    await this.prisma.traceEditOverlay.deleteMany({
      where: { projectId, traceId },
    });
  }

  async deleteIfUnchanged({
    projectId,
    traceId,
    updatedAt,
  }: {
    projectId: string;
    traceId: string;
    updatedAt: Instant;
  }): Promise<boolean> {
    const { count } = await this.prisma.traceEditOverlay.deleteMany({
      where: { projectId, traceId, updatedAt: new Date(updatedAt.epochMilliseconds) },
    });

    return count > 0;
  }
}
