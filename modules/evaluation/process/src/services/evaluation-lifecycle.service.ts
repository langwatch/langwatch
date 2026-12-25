import type {
  EvaluationBatchWindowSettledEventData,
  EvaluationMonitorErrorRateExceededEventData,
  EvaluationMonitorQueryRefusedEventData,
  EvaluationOnlineEvaluationCappedEventData,
  EvaluationOnlineEvaluationResumedEventData,
  EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { EventingCommands, RetentionPolicyResolver } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type {
  TraceRowsErasedEventData,
  TraceRowsEraseFailedEventData,
} from "@langwatch/trace-contract";

import type {
  EvaluationLifecyclePipeline,
  EvaluationTraceErasureHandler,
} from "../eventing/evaluation-lifecycle.pipeline.ts";
import { buildEvaluationLifecyclePipeline } from "../eventing/evaluation-lifecycle.pipeline.ts";

const logger = createLogger("langwatch:evaluation:lifecycle");

/**
 * Records evaluation's own lifecycle facts on its pipeline: that a person ran one by hand, that one
 * settled, that a monitor's runs mostly errored, that the privacy settings refuse its query, and
 * that one reached its daily cap. Peers react from their own side (§9).
 */
export class EvaluationLifecycleService {
  readonly pipeline: EvaluationLifecyclePipeline;
  #commands: EventingCommands<EvaluationLifecyclePipeline> | undefined;

  static create(
    input: {
      retention?: RetentionPolicyResolver;
      /** Evaluation's part of a GDPR erasure, run on trace's marked chunks (ADR-217). */
      eraseMarkedTraces?: EvaluationTraceErasureHandler;
    } = {},
  ): EvaluationLifecycleService {
    return new EvaluationLifecycleService(input.retention, input.eraseMarkedTraces);
  }

  private constructor(
    retention: RetentionPolicyResolver | undefined,
    eraseMarkedTraces: EvaluationTraceErasureHandler | undefined,
  ) {
    this.pipeline = buildEvaluationLifecyclePipeline(retention, eraseMarkedTraces);
  }

  /** Throws to be retried: the erasure records it only after its rows are gone. */
  async traceRowsErased(fact: TraceRowsErasedEventData): Promise<void> {
    await this.#senders().recordTraceRowsErased.send({ ...fact, tenantId: fact.projectId });
  }

  /** Throws to be retried: the erasure's retries ran out, and trace folds this as failed. */
  async traceRowsEraseFailed(fact: TraceRowsEraseFailedEventData): Promise<void> {
    await this.#senders().recordTraceRowsEraseFailed.send({ ...fact, tenantId: fact.projectId });
  }

  /** Binds the lifecycle pipeline's own senders. */
  connect(commands: EventingCommands<EvaluationLifecyclePipeline>): void {
    this.#commands = commands;
  }

  /** Never throws: a person's evaluation is not failed for want of a record of it. */
  async ran(input: { userId: string; projectId: string }): Promise<void> {
    try {
      await this.#senders().recordEvaluationRan.send({
        tenantId: input.projectId,
        occurredAt: nowInstant().epochMilliseconds,
        userId: input.userId,
        projectId: input.projectId,
      });
    } catch (error) {
      logger.error(
        { error, projectId: input.projectId },
        "the evaluation ran event was not recorded",
      );
    }
  }

  /** Throws to be retried: the settled evaluation's own subscriber calls it. */
  async completed(input: {
    projectId: string;
    run: Pick<EvaluationRunData, "evaluationId" | "evaluatorType" | "score" | "passed">;
    occurredAt: number;
  }): Promise<void> {
    const { projectId, run } = input;
    await this.#senders().recordEvaluationLifecycleCompleted.send({
      tenantId: projectId,
      occurredAt: input.occurredAt,
      projectId,
      evaluationId: run.evaluationId,
      evaluatorType: run.evaluatorType,
      score: run.score,
      passed: run.passed,
    });
  }

  /** Throws to be retried: the error-rate count calls it once per monitor revision. */
  async monitorErrorRateExceeded(
    input: Omit<EvaluationMonitorErrorRateExceededEventData, "tenantId">,
  ): Promise<void> {
    await this.#senders().recordMonitorErrorRateExceeded.send({
      ...input,
      tenantId: input.projectId,
    });
  }

  /** Throws to be retried: every later tick that refuses the query sends it; the key absorbs it. */
  async monitorQueryRefused(
    input: Omit<EvaluationMonitorQueryRefusedEventData, "tenantId">,
  ): Promise<void> {
    await this.#senders().recordMonitorQueryRefused.send({ ...input, tenantId: input.projectId });
  }

  /** Throws to be retried: the budget check sends it once per stop; the key absorbs a resend. */
  async onlineEvaluationCapped(
    input: Omit<EvaluationOnlineEvaluationCappedEventData, "tenantId">,
  ): Promise<void> {
    await this.#senders().recordOnlineEvaluationCapped.send({
      ...input,
      tenantId: input.projectId,
    });
  }

  /** Throws to be retried: the next run let through sends it again. */
  async onlineEvaluationResumed(
    input: Omit<EvaluationOnlineEvaluationResumedEventData, "tenantId">,
  ): Promise<void> {
    await this.#senders().recordOnlineEvaluationResumed.send({
      ...input,
      tenantId: input.projectId,
    });
  }

  /** Throws to be retried: the batch clock sends it once per window; the key absorbs a resend. */
  async batchWindowSettled(
    input: Omit<EvaluationBatchWindowSettledEventData, "tenantId">,
  ): Promise<void> {
    await this.#senders().recordBatchWindowSettled.send({ ...input, tenantId: input.projectId });
  }

  #senders(): EventingCommands<EvaluationLifecyclePipeline> {
    if (!this.#commands) {
      throw new Error("evaluation_lifecycle pipeline senders are not connected yet");
    }

    return this.#commands;
  }
}
