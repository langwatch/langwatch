import type { EventingCommands } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  hasErasureAttemptsLeft,
  isMarkedForOwner,
  traceErasureFailureReason,
} from "@langwatch/trace-contract";

import {
  buildInstantEvalTraceErasurePipeline,
  type InstantEvalTraceErasureDelivery,
  type InstantEvalTraceErasurePipeline,
} from "../eventing/instant-eval-trace-erasure.pipeline.ts";
import type { EvalResultsRepository } from "../repositories/eval-results.repository.ts";
import type { InstantEvalJudgmentsRepository } from "../repositories/instant-eval-judgments.repository.ts";

/** The owner name trace waits for (TRACE_ERASURE_OWNERS). */
const INSTANT_EVAL_ERASURE_OWNER = "instant-eval";

const logger = createLogger("langwatch:instant-eval:trace-erasure");

/**
 * Instant Eval's part of a GDPR erasure (ADR-217, ARCHITECTURE §9.1): on trace's marked chunk it
 * erases its own judgments and results of those traces, then records the fact trace folds as its progress.
 * Throws to be retried; the last delivery records the failure instead.
 */
export class InstantEvalTraceErasureService {
  readonly pipeline: InstantEvalTraceErasurePipeline;
  #commands: EventingCommands<InstantEvalTraceErasurePipeline> | undefined;

  private constructor(
    private readonly judgments: Pick<InstantEvalJudgmentsRepository, "eraseTraces">,
    private readonly results: Pick<EvalResultsRepository, "eraseTraces">,
  ) {
    this.pipeline = buildInstantEvalTraceErasurePipeline({
      eraseMarkedTraces: (delivery) => this.eraseMarkedTraces(delivery),
    });
  }

  static create({
    judgments,
    results,
  }: {
    judgments: Pick<InstantEvalJudgmentsRepository, "eraseTraces">;
    results: Pick<EvalResultsRepository, "eraseTraces">;
  }): InstantEvalTraceErasureService {
    return new InstantEvalTraceErasureService(judgments, results);
  }

  /** Binds the pipeline's own senders. */
  connect(commands: EventingCommands<InstantEvalTraceErasurePipeline>): void {
    this.#commands = commands;
  }

  async eraseMarkedTraces({
    marked,
    markedEventId,
    deliveryAttempt,
  }: InstantEvalTraceErasureDelivery): Promise<void> {
    if (!isMarkedForOwner({ marked, owner: INSTANT_EVAL_ERASURE_OWNER })) return;
    const commands = this.#senders();
    const { requestId, organizationId, projectId, traceIds, chunk } = marked;
    try {
      await this.judgments.eraseTraces({ tenantId: projectId, traceIds });
      await this.results.eraseTraces({ tenantId: projectId, traceIds });
    } catch (error) {
      if (hasErasureAttemptsLeft({ deliveryAttempt })) throw error;
      logger.error(
        { error, requestId, projectId, chunkIndex: chunk.index, deliveryAttempt },
        "gave up erasing judgments of a marked chunk; the request reads failed",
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

  #senders(): EventingCommands<InstantEvalTraceErasurePipeline> {
    if (!this.#commands) {
      throw new Error("instant_eval_trace_erasure pipeline senders are not connected yet");
    }
    return this.#commands;
  }
}
