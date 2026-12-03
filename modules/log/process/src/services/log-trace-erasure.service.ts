import type { EventingCommands, OwnEventStore } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildLogTraceErasurePipeline,
  type LogMarkedTraceErasure,
  type LogTraceErasurePipeline,
} from "../eventing/log-trace-erasure.pipeline.ts";
import type { CanonicalLogRecordAppendRepository } from "../repositories/canonical-log-record-append.repository.ts";

const OWNER = "log";
type LogRecordRows = Pick<
  CanonicalLogRecordAppendRepository,
  "findRecordIdsOfTraces" | "eraseTraces"
>;
const logger = createLogger("langwatch:log:trace-erasure");

/**
 * Log's part of a GDPR erasure (ADR-217 §11): on trace's marked chunk it erases the traces' log
 * records, their events first, then records the fact trace folds as its progress. A failure throws
 * to be retried; on the last delivery it records the chunk failed instead.
 */
export class LogTraceErasureService {
  readonly pipeline: LogTraceErasurePipeline;
  #commands: EventingCommands<LogTraceErasurePipeline> | undefined;
  #recordEvents: OwnEventStore | undefined;

  private constructor(private readonly rows: LogRecordRows) {
    this.pipeline = buildLogTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({ rows }: { rows: LogRecordRows }): LogTraceErasureService {
    return new LogTraceErasureService(rows);
  }

  /** The event store of log_processing, handed over when that pipeline installs. */
  bindRecordEvents(eventStore: OwnEventStore | undefined): void {
    this.#recordEvents = eventStore;
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<LogTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: LogMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    const commands = this.#senders();
    try {
      await this.#erase({ tenantId: projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up erasing log records of traces deleted forever",
      );
      await commands.recordTraceRowsEraseFailed.send({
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
    await commands.recordTraceRowsErased.send({
      tenantId: projectId,
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
      erasedTraceCount: traceIds.length,
    });
  }

  /** The records are found first and deleted last, so a retry still finds every event to erase. */
  async #erase({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const recordIds = await this.rows.findRecordIdsOfTraces({ tenantId, traceIds });
    await this.eraseRecordEvents({ tenantId, recordIds });
    await this.rows.eraseTraces({ tenantId, traceIds });
  }

  /** The records' events alone: one still queued when its trace was erased has no row to find. */
  async eraseRecordEvents({
    tenantId,
    recordIds,
  }: {
    tenantId: string;
    recordIds: readonly string[];
  }): Promise<void> {
    if (recordIds.length === 0) return;
    const events = this.#recordEvents;
    if (!events?.erase) {
      throw new Error("log_processing was installed without an event store that erases");
    }
    await events.erase({ tenantId, aggregateIds: recordIds });
  }

  #senders(): EventingCommands<LogTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("log_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
