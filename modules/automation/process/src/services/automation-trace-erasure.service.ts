import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildAutomationTraceErasurePipeline,
  type AutomationTraceErasureDelivery,
  type AutomationTraceErasurePipeline,
} from "../eventing/automation-trace-erasure.pipeline.ts";
import type { TriggerRepository } from "../repositories/trigger.repository.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const AUTOMATION_ERASURE_OWNER = "automation";

const logger = createLogger("langwatch:automation:trace-erasure");

/**
 * Automation's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it
 * erases its own sent-alert records of those traces, then records the fact trace folds as its
 * progress. Throws to be retried; the last delivery records the failure instead.
 */
export class AutomationTraceErasureService {
  readonly pipeline: AutomationTraceErasurePipeline;
  #commands: EventingCommands<AutomationTraceErasurePipeline> | undefined;

  private constructor(private readonly sends: Pick<TriggerRepository, "eraseSendsOfTraces">) {
    this.pipeline = buildAutomationTraceErasurePipeline({
      eraseMarkedTraces: (delivery) => this.eraseMarkedTraces(delivery),
    });
  }

  static create({
    sends,
  }: {
    sends: Pick<TriggerRepository, "eraseSendsOfTraces">;
  }): AutomationTraceErasureService {
    return new AutomationTraceErasureService(sends);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<AutomationTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: AutomationTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: AUTOMATION_ERASURE_OWNER })) return;
    const commands = this.#senders();
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    try {
      await this.sends.eraseSendsOfTraces({ projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing sent-alert records of a marked chunk; the request reads failed",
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

  #senders(): EventingCommands<AutomationTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("automation_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
