import { createLogger } from "@langwatch/observability";
import {
  isErasureRetried,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  type TraceErasureMarkingCursor,
  type TraceErasureRequestedEventData,
  type TraceErasureRetriedEventData,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import type { TraceErasureRequestReader } from "../repositories/trace-erasure-request.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import { erasureFloorOf } from "../rules/trace-removal.rules.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

const logger = createLogger("langwatch:trace:erasure-marking");

type TraceErasureMarkingServiceDeps = {
  removals: Pick<TraceRemovalRepository, "findTraceIdsByUserId" | "findFirstSeen">;
  requests: TraceErasureRequestReader;
  commands: TraceRemovalCommandsService;
};

/** The event that woke a marking step, and which delivery of it this is. */
type MarkingDelivery = { causeEventId: string; deliveryAttempt?: number | undefined };

type MarkingSubject = {
  requestId: string;
  organizationId: string;
  requestedByUserId: string;
  userId: string;
};

/**
 * Marks a person's traces from the worker (ADR-217), one page per step: the request marks each
 * project's first page, and each marked page marks the next after its last trace. A step that
 * runs again marks nothing twice; one out of retries is recorded, and a retry goes on from it.
 */
export class TraceErasureMarkingService {
  private constructor(private readonly deps: TraceErasureMarkingServiceDeps) {}

  static create(deps: TraceErasureMarkingServiceDeps): TraceErasureMarkingService {
    return new TraceErasureMarkingService(deps);
  }

  /** Selected traces are marked with their request, so only a person's request starts here. */
  async markRequested({
    requested,
    delivery,
  }: {
    requested: TraceErasureRequestedEventData;
    delivery: MarkingDelivery;
  }): Promise<void> {
    const { kind, userId } = requested.subject;
    if (kind !== "user_id" || userId === null) return;
    await this.markEach({
      subject: { ...requested, userId },
      cursors: requested.projectIds.map((projectId) => ({
        projectId,
        nextChunkIndex: 0,
        afterTraceId: "",
      })),
      delivery,
    });
  }

  async markAfter({
    marked,
    delivery,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    delivery: MarkingDelivery;
  }): Promise<void> {
    const afterTraceId = marked.traceIds.at(-1);
    if (marked.forUserId === undefined || afterTraceId === undefined) return;
    await this.markEach({
      subject: { ...marked, userId: marked.forUserId },
      cursors: [
        { projectId: marked.projectId, nextChunkIndex: marked.chunk.index + 1, afterTraceId },
      ],
      delivery,
    });
  }

  async markRetried({
    organizationId,
    retried,
    delivery,
  }: {
    organizationId: string;
    retried: TraceErasureRetriedEventData;
    delivery: MarkingDelivery;
  }): Promise<void> {
    const { requestId, markings = [] } = retried;
    if (markings.length === 0) return;
    const record = await this.deps.requests.findById({ organizationId, requestId });
    const userId = record?.subjectUserId ?? null;
    if (!record || userId === null) return;
    await this.markEach({
      subject: { requestId, organizationId, requestedByUserId: record.requestedByUserId, userId },
      cursors: markings,
      delivery,
    });
  }

  /** One project's failure never keeps the others from being marked. */
  private async markEach({
    subject,
    cursors,
    delivery,
  }: {
    subject: MarkingSubject;
    cursors: readonly TraceErasureMarkingCursor[];
    delivery: MarkingDelivery;
  }): Promise<void> {
    const failures: unknown[] = [];
    for (const cursor of cursors) {
      try {
        await this.markPage({ subject, cursor });
      } catch (error) {
        if (isErasureRetried({ error, ...delivery })) failures.push(error);
        else await this.recordFailed({ subject, cursor, error, delivery });
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  private async markPage({
    subject: { requestId, organizationId, requestedByUserId, userId },
    cursor: { projectId, nextChunkIndex, afterTraceId },
  }: {
    subject: MarkingSubject;
    cursor: TraceErasureMarkingCursor;
  }): Promise<void> {
    const { removals, commands } = this.deps;
    const traceIds = await removals.findTraceIdsByUserId({
      tenantId: projectId,
      userId,
      afterTraceId,
      limit: TRACE_REMOVAL_EVENT_CHUNK_SIZE,
    });
    if (traceIds.length === 0) {
      await commands.erasure.finishMarking.send({
        tenantId: organizationId,
        requestId,
        projectId,
        chunkCount: nextChunkIndex,
      });
      return;
    }
    // Read before the mark: the erase deletes the rows that hold these times.
    const firstSeen = await removals.findFirstSeen({ tenantId: projectId, traceIds });
    await commands.erasure.markTraces.send({
      tenantId: organizationId,
      requestId,
      organizationId,
      projectId,
      requestedByUserId,
      traceIds,
      chunk: { index: nextChunkIndex },
      forUserId: userId,
      ...erasureFloorOf({ traceIds, firstSeen }),
    });
  }

  private async recordFailed({
    subject: { requestId, organizationId },
    cursor,
    error,
    delivery,
  }: {
    subject: MarkingSubject;
    cursor: TraceErasureMarkingCursor;
    error: unknown;
    delivery: MarkingDelivery;
  }): Promise<void> {
    logger.error(
      { error, requestId, projectId: cursor.projectId, chunkIndex: cursor.nextChunkIndex },
      "gave up marking a person's traces after its retries; the request reads failed",
    );
    await this.deps.commands.erasure.recordMarkingFailed.send({
      tenantId: organizationId,
      requestId,
      ...cursor,
      reason: traceErasureFailureReason(error),
      causeEventId: delivery.causeEventId,
    });
  }
}
