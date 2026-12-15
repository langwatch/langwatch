import type { OwnEventStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
  type TraceRowsEraseFailedEventData,
  type TraceRowsErasedEventData,
} from "@langwatch/trace-contract";

import type { AnnotationTraceErasureDelivery } from "../eventing/annotation-lifecycle.pipeline.ts";
import type { AnnotationQueueItemRepository } from "../repositories/annotation-queue-item.repository.ts";
import type { AnnotationRepository } from "../repositories/annotation.repository.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const ANNOTATION_ERASURE_OWNER = "annotation";

const logger = createLogger("langwatch:annotation:trace-erasure");

/** Where a created, updated or deleted annotation's event names its trace. */
const ANNOTATION_EVENT_TRACE_ID_PATH = ["traceId"] as const;

type AnnotationEvents = Pick<OwnEventStore, "findAggregateIdsOfTraces" | "erase">;

type AnnotationTraceErasureServiceDeps = Readonly<{
  annotations: Pick<AnnotationRepository, "eraseTraces">;
  /** annotation_lifecycle's own event store, read at call time: it arrives with the pipeline. */
  events: () => AnnotationEvents | undefined;
  queueItems: Pick<AnnotationQueueItemRepository, "eraseTraces">;
  /** Records `lw.annotation.trace_rows_erased` on annotation_lifecycle. */
  record: (fact: TraceRowsErasedEventData) => Promise<void>;
  /** Records `lw.annotation.trace_rows_erase_failed` on annotation_lifecycle. */
  recordFailed: (fact: TraceRowsEraseFailedEventData) => Promise<void>;
}>;

/**
 * Annotation's part of a GDPR erasure (ADR-217 §11): on trace's marked chunk it erases its
 * annotations' events (their comment and expected output), queue items and rows, then records the
 * fact trace folds. The event log names the annotations, so one deleted earlier is erased too.
 */
export class AnnotationTraceErasureService {
  private constructor(private readonly deps: AnnotationTraceErasureServiceDeps) {}

  static create(deps: AnnotationTraceErasureServiceDeps): AnnotationTraceErasureService {
    return new AnnotationTraceErasureService(deps);
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: AnnotationTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: ANNOTATION_ERASURE_OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk, tracesFromMs } = marked;
    try {
      await this.#eraseEvents({ tenantId: projectId, traceIds, receivedAtFromMs: tracesFromMs });
      await this.deps.queueItems.eraseTraces({ projectId, traceIds });
      await this.deps.annotations.eraseTraces({ projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing annotations of a marked chunk; the request reads failed",
      );
      await this.deps.recordFailed({
        requestId,
        organizationId,
        projectId,
        chunkIndex: chunk.index,
        traceIds,
        markedEventId,
        reason: traceErasureFailureReason(error),
      });
      return;
    }
    await this.deps.record({
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  /** Every event of the traces' annotations; a retry finds whatever an earlier delivery left. */
  async #eraseEvents({
    tenantId,
    traceIds,
    receivedAtFromMs,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    receivedAtFromMs: number | undefined;
  }): Promise<void> {
    const events = this.deps.events();
    if (!events?.findAggregateIdsOfTraces || !events.erase) {
      throw new Error("annotation_lifecycle was installed without an event store that erases");
    }
    const aggregateIds = await events.findAggregateIdsOfTraces({
      tenantId,
      traceIdPath: ANNOTATION_EVENT_TRACE_ID_PATH,
      traceIds,
      receivedAtFromMs,
    });
    await events.erase({ tenantId, aggregateIds });
  }
}
