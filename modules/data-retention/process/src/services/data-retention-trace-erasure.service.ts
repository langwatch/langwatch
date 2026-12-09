import type { EventingCommandSender } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import type {
  RecordDataRetentionTraceRowsEraseFailedCommandData,
  RecordDataRetentionTraceRowsErasedCommandData,
} from "../eventing/data-retention-facts.commands.ts";
import type { DataRetentionTraceErasureDelivery } from "../eventing/data-retention-facts.pipeline.ts";
import type { PinnedTraceRepository } from "../repositories/pinned-trace.repository.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const DATA_RETENTION_ERASURE_OWNER = "data-retention";

const logger = createLogger("langwatch:data-retention:trace-erasure");

type Sender<Data> = Pick<EventingCommandSender<Data>, "send">;
type TraceErasureSenders = Readonly<{
  erased: Sender<RecordDataRetentionTraceRowsErasedCommandData>;
  failed: Sender<RecordDataRetentionTraceRowsEraseFailedCommandData>;
}>;

/**
 * data-retention's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it
 * erases its pins of those traces, then records the fact trace folds as its progress. Throws to
 * be retried; the last delivery records the failure instead.
 */
export class DataRetentionTraceErasureService {
  #senders: TraceErasureSenders | undefined;

  private constructor(private readonly pins: Pick<PinnedTraceRepository, "eraseTraces">) {}

  static create({
    pins,
  }: {
    pins: Pick<PinnedTraceRepository, "eraseTraces">;
  }): DataRetentionTraceErasureService {
    return new DataRetentionTraceErasureService(pins);
  }

  /** Binds data_retention_facts' senders once the pipeline registers in this process. */
  connect(senders: TraceErasureSenders): void {
    this.#senders = senders;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: DataRetentionTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: DATA_RETENTION_ERASURE_OWNER })) return;
    const senders = this.#connected();
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    try {
      await this.pins.eraseTraces({ projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing pins of a marked chunk; the request reads failed",
      );
      await senders.failed.send({
        tenantId: projectId,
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
    await senders.erased.send({
      tenantId: projectId,
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  #connected(): TraceErasureSenders {
    if (!this.#senders) {
      throw new Error("data_retention_facts pipeline senders are not connected yet");
    }
    return this.#senders;
  }
}
