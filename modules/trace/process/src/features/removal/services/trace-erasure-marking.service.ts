import { createLogger } from "@langwatch/observability";
import {
  type FiledProject,
  isErasureRetried,
  TRACE_REMOVAL_EVENT_CHUNK_SIZE,
  type TraceErasureMarkingCursor,
  type TraceErasureRequestedEventData,
  type TraceErasureRetriedEventData,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import type {
  TraceErasureRequestReader,
  TraceErasureRequestRecord,
} from "../repositories/trace-erasure-request.repository.ts";
import type { TraceRemovalRepository } from "../repositories/trace-removal.repository.ts";
import {
  checkMarking,
  isShortfallGone,
  type MarkingCheck,
  markingShortfallReason,
  SAME_PERSON_REQUEST_LIMIT,
  samePersonRequestIds,
} from "../rules/trace-erasure-marking.rules.ts";
import { markedTraceCountOf } from "../rules/trace-erasure-request.rules.ts";
import { erasureFloorOf } from "../rules/trace-removal.rules.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

const logger = createLogger("langwatch:trace:erasure-marking");

type TraceErasureMarkingServiceDeps = {
  removals: Pick<
    TraceRemovalRepository,
    "findTraceIdsByUserId" | "findFirstSeen" | "countTracesBetween" | "countMarkedBy"
  >;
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
  /** What filing counted per project, when the step was woken by the request itself. */
  filed?: readonly FiledProject[] | undefined;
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
        await this.markPage({ subject, cursor, delivery });
      } catch (error) {
        if (isErasureRetried({ error, ...delivery })) failures.push(error);
        else await this.recordFailed({ subject, cursor, error, delivery });
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  private async markPage({
    subject,
    cursor,
    delivery,
  }: {
    subject: MarkingSubject;
    cursor: TraceErasureMarkingCursor;
    delivery: MarkingDelivery;
  }): Promise<void> {
    const { requestId, organizationId, requestedByUserId, userId } = subject;
    const { projectId, nextChunkIndex, afterTraceId } = cursor;
    const { removals, commands, requests } = this.deps;
    // A step that runs again leaves a project to its own chain once this page is recorded.
    const record = await requests.findById({ organizationId, requestId });
    if (!record) throw new Error("The request's record is not readable yet");
    const project = record.progress[projectId];
    if (project && (project.chunkCount !== null || project.chunks[String(nextChunkIndex)])) return;
    const traceIds = await removals.findTraceIdsByUserId({
      tenantId: projectId,
      userId,
      afterTraceId,
      limit: TRACE_REMOVAL_EVENT_CHUNK_SIZE,
      requestId,
    });
    if (traceIds.length === 0) {
      await this.finish({ subject, cursor, delivery, record });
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

  /**
   * The project's end. Short of what filing counted, the queue reads again; its last delivery
   * finishes only when the traces it missed left the store (retention or another erasure), else
   * records failed with the difference and a Retry reads again from the first trace.
   */
  private async finish({
    subject,
    cursor,
    delivery,
    record,
  }: {
    subject: MarkingSubject;
    cursor: TraceErasureMarkingCursor;
    delivery: MarkingDelivery;
    record: TraceErasureRequestRecord;
  }): Promise<void> {
    const { requestId, organizationId } = subject;
    const { projectId, nextChunkIndex } = cursor;
    const check = checkOf({ filed: subject.filed, cursor, record });
    if (check.outcome === "short") {
      const { shortfall } = check;
      const error = new Error(markingShortfallReason(shortfall));
      if (isErasureRetried({ error, ...delivery })) throw error;
      const gone = shortfall.window
        ? isShortfallGone({
            shortfall,
            tracesInWindow: await this.deps.removals.countTracesBetween({
              tenantId: projectId,
              ...shortfall.window,
            }),
            markedForPersonNow: await this.deps.removals.countMarkedBy({
              tenantId: projectId,
              requestIds: await this.samePersonRequests({ subject }),
            }),
          })
        : false;
      if (!gone) {
        await this.recordFailed({
          subject,
          cursor: { ...cursor, afterTraceId: "" },
          error,
          delivery,
        });
        return;
      }
      logger.warn(
        { requestId, projectId, filed: shortfall.filed, marked: shortfall.marked },
        "finished marking with fewer traces than filed: the rest left the store",
      );
    }
    await this.deps.commands.erasure.finishMarking.send({
      tenantId: organizationId,
      requestId,
      projectId,
      chunkCount: nextChunkIndex,
    });
  }

  private async samePersonRequests({
    subject: { organizationId, userId, requestId },
  }: {
    subject: MarkingSubject;
  }): Promise<string[]> {
    const requests = await this.deps.requests.findByOrganization({
      organizationId,
      limit: SAME_PERSON_REQUEST_LIMIT,
    });
    return samePersonRequestIds({ requests, userId, requestId });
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

/** What filing counted against what the request marked here, from the event or the record. */
function checkOf({
  filed,
  cursor: { projectId, nextChunkIndex },
  record,
}: {
  filed: readonly FiledProject[] | undefined;
  cursor: TraceErasureMarkingCursor;
  record: TraceErasureRequestRecord;
}): MarkingCheck {
  const fromEvent = filed?.find((project) => project.projectId === projectId);
  const marked = markedTraceCountOf({ state: record, projectId, beforeChunk: nextChunkIndex });
  return checkMarking({ filed: fromEvent ?? record.progress[projectId]?.filed, marked });
}
