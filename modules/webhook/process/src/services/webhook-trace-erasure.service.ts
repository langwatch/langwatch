import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildWebhookTraceErasurePipeline,
  type WebhookMarkedTraceErasure,
  type WebhookTraceErasurePipeline,
} from "../eventing/webhook-trace-erasure.pipeline.ts";
import type { WebhookDeliveryErasureService } from "./webhook-delivery-erasure.service.ts";

const OWNER = "webhook";
const logger = createLogger("langwatch:webhook:trace-erasure");

/**
 * Webhook's part of a GDPR erasure (ADR-217): on trace's marked chunk it clears the traces'
 * deliveries, then records the fact trace folds as its progress. A failure throws to be retried;
 * on the last delivery it records the chunk failed instead.
 */
export class WebhookTraceErasureService {
  readonly pipeline: WebhookTraceErasurePipeline;
  #commands: EventingCommands<WebhookTraceErasurePipeline> | undefined;

  private constructor(
    private readonly deliveries: Pick<WebhookDeliveryErasureService, "eraseTraces">,
  ) {
    this.pipeline = buildWebhookTraceErasurePipeline({
      eraseMarkedTraces: (input) => this.eraseMarkedTraces(input),
    });
  }

  static create({
    deliveries,
  }: {
    deliveries: Pick<WebhookDeliveryErasureService, "eraseTraces">;
  }): WebhookTraceErasureService {
    return new WebhookTraceErasureService(deliveries);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<WebhookTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: WebhookMarkedTraceErasure): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: OWNER })) return;
    const { requestId, organizationId, projectId, traceIds, chunk, tracesFromMs } = marked;
    const commands = this.#senders();
    const recorded = {
      tenantId: projectId,
      requestId,
      organizationId,
      projectId,
      chunkIndex: chunk.index,
    };
    try {
      await this.deliveries.eraseTraces({ organizationId, projectId, traceIds, tracesFromMs });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index },
        "gave up clearing webhook deliveries of traces deleted forever",
      );
      await commands.recordTraceRowsEraseFailed.send({
        ...recorded,
        traceIds,
        markedEventId,
        reason: traceErasureFailureReason(error),
      });
      return;
    }
    await commands.recordTraceRowsErased.send({
      ...recorded,
      erasedTraceCount: traceIds.length,
    });
  }

  #senders(): EventingCommands<WebhookTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("webhook_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
