import type { StoredProjection, StoredProjectionRead } from "@langwatch/eventing";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import {
  erasureTimelineEntrySchema,
  type TraceErasureSource,
  type TraceErasureStatus,
  type TraceErasureSubjectKind,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  type FinishedTraceErasure,
  type TraceErasureRequestRecord,
  TraceErasureRequestRepository,
} from "../../features/removal/repositories/trace-erasure-request.repository.ts";
import {
  erasureProgressSchema,
  type TraceErasureRequestState,
} from "../../features/removal/rules/trace-erasure-request.rules.ts";

type Row = Prisma.TraceErasureRequestGetPayload<Record<string, never>>;

const timelineSchema = z.array(erasureTimelineEntrySchema);

/** The `trace_erasure` aggregate's folded rows; JSON columns are parsed once, here. */
export class PrismaTraceErasureRequestRepository extends TraceErasureRequestRepository {
  private constructor(private readonly prisma: PrismaClient) {
    super();
  }

  static create(prisma: PrismaClient): PrismaTraceErasureRequestRepository {
    return new PrismaTraceErasureRequestRepository(prisma);
  }

  async getProjection({
    requestId,
  }: {
    requestId: string;
  }): Promise<StoredProjectionRead<TraceErasureRequestState>> {
    const row = await this.prisma.traceErasureRequest.findUnique({ where: { id: requestId } });
    if (!row) return { kind: "empty" };
    return {
      kind: "folded",
      projection: {
        state: stateOf(row),
        cursor: { acceptedAt: Number(row.lastAcceptedAt), eventId: row.lastAppliedEventId },
        occurredAt: Number(row.lastOccurredAt),
        createdAt: row.createdAt.getTime(),
        updatedAt: row.updatedAt.getTime(),
        version: row.projectionVersion,
      },
    };
  }

  async storeProjection({
    projection,
  }: {
    projection: StoredProjection<TraceErasureRequestState>;
  }): Promise<void> {
    const { state, cursor } = projection;
    const columns = {
      organizationId: state.organizationId,
      requestedByUserId: state.requestedByUserId,
      reference: state.reference,
      subjectKind: state.subjectKind,
      subjectUserId: state.subjectUserId,
      source: state.source,
      projectIds: state.projectIds,
      traceCount: state.traceCount,
      erasedTraceCount: state.erasedTraceCount,
      status: state.status,
      progress: state.progress as Prisma.InputJsonValue,
      timeline: state.timeline as Prisma.InputJsonValue,
      requestedAt: new Date(state.requestedAt),
      erasingStartedAt: state.erasingStartedAt === null ? null : new Date(state.erasingStartedAt),
      finishedAt: state.finishedAt === null ? null : new Date(state.finishedAt),
      lastAppliedEventId: cursor.eventId,
      lastAcceptedAt: BigInt(cursor.acceptedAt),
      lastOccurredAt: BigInt(projection.occurredAt),
      projectionVersion: projection.version,
    };
    await this.prisma.traceErasureRequest.upsert({
      where: { id: state.requestId },
      create: { id: state.requestId, ...columns },
      update: columns,
    });
  }

  async findByOrganization({
    organizationId,
    limit,
  }: {
    organizationId: string;
    limit: number;
  }): Promise<TraceErasureRequestRecord[]> {
    const rows = await this.prisma.traceErasureRequest.findMany({
      where: { organizationId },
      orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return rows.map(recordOf);
  }

  async findById({
    organizationId,
    requestId,
  }: {
    organizationId: string;
    requestId: string;
  }): Promise<TraceErasureRequestRecord | null> {
    const row = await this.prisma.traceErasureRequest.findFirst({
      where: { id: requestId, organizationId },
    });
    return row ? recordOf(row) : null;
  }

  async findFinished({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<FinishedTraceErasure[]> {
    const done: TraceErasureStatus = "done";
    const rows = await this.prisma.traceErasureRequest.findMany({
      where: { organizationId, status: done },
      select: {
        id: true,
        organizationId: true,
        requestedByUserId: true,
        reference: true,
        source: true,
        projectIds: true,
      },
    });
    return rows.map(({ id, source, ...row }) => ({
      requestId: id,
      source: source as TraceErasureSource,
      ...row,
    }));
  }

  async findFailed({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<TraceErasureRequestRecord[]> {
    const failed: TraceErasureStatus = "failed";
    const rows = await this.prisma.traceErasureRequest.findMany({
      where: { organizationId, status: failed },
      orderBy: [{ requestedAt: "asc" }, { id: "asc" }],
    });
    return rows.map(recordOf);
  }
}

function recordOf(row: Row): TraceErasureRequestRecord {
  return { ...stateOf(row), lastAppliedEventId: row.lastAppliedEventId };
}

function stateOf(row: Row): TraceErasureRequestState {
  return {
    requestId: row.id,
    organizationId: row.organizationId,
    requestedByUserId: row.requestedByUserId,
    reference: row.reference,
    subjectKind: row.subjectKind as TraceErasureSubjectKind,
    subjectUserId: row.subjectUserId,
    source: row.source as TraceErasureSource,
    projectIds: row.projectIds,
    traceCount: row.traceCount,
    erasedTraceCount: row.erasedTraceCount,
    status: row.status as TraceErasureStatus,
    progress: erasureProgressSchema.parse(row.progress),
    timeline: timelineSchema.parse(row.timeline),
    requestedAt: row.requestedAt.getTime(),
    erasingStartedAt: row.erasingStartedAt?.getTime() ?? null,
    finishedAt: row.finishedAt?.getTime() ?? null,
  };
}
