import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildGatewayTraceErasurePipeline,
  type GatewayTraceErasureDelivery,
  type GatewayTraceErasurePipeline,
} from "../eventing/gateway-trace-erasure.pipeline.ts";
import type { GatewayRealtimeSessionRepository } from "../repositories/gateway-realtime-session.repository.ts";
import type { GatewaySpendErasureService } from "./gateway-spend-erasure.service.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const GATEWAY_ERASURE_OWNER = "gateway";

const logger = createLogger("langwatch:gateway:trace-erasure");

/**
 * The gateway's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk
 * it erases its realtime voice sessions of those traces and the caller data on their spend, then
 * records the fact trace folds. Throws to be retried; the last delivery records the failure.
 */
export class GatewayTraceErasureService {
  readonly pipeline: GatewayTraceErasurePipeline;
  #commands: EventingCommands<GatewayTraceErasurePipeline> | undefined;

  private constructor(
    private readonly sessions: Pick<GatewayRealtimeSessionRepository, "eraseTraces">,
    private readonly spend: Pick<GatewaySpendErasureService, "eraseTraces">,
  ) {
    this.pipeline = buildGatewayTraceErasurePipeline({
      eraseMarkedTraces: (delivery) => this.eraseMarkedTraces(delivery),
    });
  }

  static create({
    sessions,
    spend,
  }: {
    sessions: Pick<GatewayRealtimeSessionRepository, "eraseTraces">;
    spend: Pick<GatewaySpendErasureService, "eraseTraces">;
  }): GatewayTraceErasureService {
    return new GatewayTraceErasureService(sessions, spend);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<GatewayTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: GatewayTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: GATEWAY_ERASURE_OWNER })) return;
    const commands = this.#senders();
    const { requestId, organizationId, projectId, traceIds, chunk, tracesFromMs } = marked;
    try {
      // Sessions first: a call still open writes no new spend row naming the trace after this.
      await this.sessions.eraseTraces({ projectId, traceIds });
      await this.spend.eraseTraces({ tenantId: projectId, traceIds, tracesFromMs });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing voice sessions and spend of a marked chunk; the request reads failed",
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

  #senders(): EventingCommands<GatewayTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("gateway_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
