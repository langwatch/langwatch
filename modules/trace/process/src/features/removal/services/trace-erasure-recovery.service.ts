import { createLogger } from "@langwatch/observability";
import {
  type ErasureRetryResult,
  hasErasureAttemptsLeft,
  type TraceErasureTracesMarkedEventData,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import type { TraceErasureRequestRecord } from "../repositories/trace-erasure-request.repository.ts";
import {
  failedChunks,
  failedMarkings,
  nextRetryNumber,
} from "../rules/trace-erasure-request.rules.ts";
import { TRACE_ERASURE_OWNER, type TraceErasureJobService } from "./trace-erasure-job.service.ts";
import type { TraceRemovalCommandsService } from "./trace-removal-commands.service.ts";

const logger = createLogger("langwatch:trace:erasure-recovery");

type TraceErasureRecoveryServiceDeps = {
  job: Pick<TraceErasureJobService, "eraseMarkedChunk">;
  commands: TraceRemovalCommandsService;
};

/**
 * Bounds the erase job's retries and retries a failed request on an admin's word (ADR-217). A
 * chunk whose deliveries run out is recorded failed instead of holding the request "erasing";
 * a retry marks the failed chunks again, so every owner erases them as it did the first time.
 */
export class TraceErasureRecoveryService {
  private constructor(private readonly deps: TraceErasureRecoveryServiceDeps) {}

  static create(deps: TraceErasureRecoveryServiceDeps): TraceErasureRecoveryService {
    return new TraceErasureRecoveryService(deps);
  }

  /** Throws to be retried until the last attempt, which records the failure and returns. */
  async eraseMarkedChunk({
    marked,
    markedEventId,
    deliveryAttempt,
  }: {
    marked: TraceErasureTracesMarkedEventData;
    markedEventId: string;
    /** The queue's 1-based delivery attempt; absent counts as the first. */
    deliveryAttempt?: number | undefined;
  }): Promise<void> {
    try {
      await this.deps.job.eraseMarkedChunk(marked);
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      const attempt = deliveryAttempt ?? 1;
      const { organizationId, requestId, projectId, traceIds, chunk } = marked;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt: attempt },
        "gave up erasing a marked chunk of traces after its retries; the request reads failed",
      );
      await this.deps.commands.erasure.recordErasureFailed.send({
        tenantId: organizationId,
        requestId,
        projectId,
        owner: TRACE_ERASURE_OWNER,
        chunkIndex: chunk.index,
        traceIds,
        reason: traceErasureFailureReason(error),
        markedEventId,
      });
    }
  }

  /**
   * Marks every failed chunk again, and goes on marking where it stopped, under the next retry
   * number; a request not failed is kept.
   */
  async retryFailedChunks({
    record,
    callerUserId,
  }: {
    record: TraceErasureRequestRecord;
    callerUserId: string;
  }): Promise<ErasureRetryResult> {
    const failed = record.status === "failed";
    const chunks = failed ? failedChunks({ progress: record.progress }) : [];
    const markings = failed ? failedMarkings({ progress: record.progress }) : [];
    if (chunks.length + markings.length === 0)
      return { requestId: record.requestId, retriedChunkCount: 0 };
    await this.deps.commands.erasure.retryErasure.send({
      tenantId: record.organizationId,
      requestId: record.requestId,
      organizationId: record.organizationId,
      requestedByUserId: record.requestedByUserId,
      retriedByUserId: callerUserId,
      retry: nextRetryNumber({ timeline: record.timeline }),
      chunks,
      ...(markings.length > 0 && { markings }),
    });
    return {
      requestId: record.requestId,
      retriedChunkCount: chunks.length + markings.length,
    };
  }
}
