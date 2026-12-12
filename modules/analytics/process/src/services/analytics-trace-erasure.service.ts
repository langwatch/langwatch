import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildAnalyticsTraceErasurePipeline,
  type AnalyticsTraceErasureDelivery,
  type AnalyticsTraceErasurePipeline,
} from "../eventing/analytics-trace-erasure.pipeline.ts";
import type { AnalyticsEvaluationRepository } from "../repositories/analytics-persistence.repository.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const ANALYTICS_ERASURE_OWNER = "analytics";

const logger = createLogger("langwatch:analytics:trace-erasure");

/**
 * Analytics' part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it
 * erases its own evaluation_analytics rows of those traces, then records the fact trace folds as
 * its progress. Throws to be retried; the last delivery records the failure instead.
 */
export class AnalyticsTraceErasureService {
  readonly pipeline: AnalyticsTraceErasurePipeline;
  #commands: EventingCommands<AnalyticsTraceErasurePipeline> | undefined;

  private constructor(
    private readonly evaluations: Pick<AnalyticsEvaluationRepository, "eraseTraces">,
  ) {
    this.pipeline = buildAnalyticsTraceErasurePipeline({
      eraseMarkedTraces: (delivery) => this.eraseMarkedTraces(delivery),
    });
  }

  static create({
    evaluations,
  }: {
    evaluations: Pick<AnalyticsEvaluationRepository, "eraseTraces">;
  }): AnalyticsTraceErasureService {
    return new AnalyticsTraceErasureService(evaluations);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<AnalyticsTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: AnalyticsTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: ANALYTICS_ERASURE_OWNER })) return;
    const commands = this.#senders();
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    try {
      await this.evaluations.eraseTraces({ tenantId: projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing evaluation_analytics rows of a marked chunk; the request reads failed",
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

  #senders(): EventingCommands<AnalyticsTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("analytics_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
