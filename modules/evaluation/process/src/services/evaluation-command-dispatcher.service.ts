import type {
  CompleteEvaluationCommandData,
  ExecuteEvaluationCommandData,
  ReportEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import { type EventingCommands, historyBatches, type QueueSendOptions } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { nowEpochMs } from "@langwatch/time";

import { ExecuteEvaluationCommand } from "../eventing/evaluation-execution.intent.ts";
import type { EvaluationProcessingPipeline } from "../eventing/evaluation-processing-definition.pipeline.ts";
import {
  BACKFILL_ITEM_DEDUP_TTL_MS,
  backfillItemJobId,
} from "../rules/evaluation-backfill.rules.ts";
import { BATCH_ITEM_DEDUP_TTL_MS, batchItemJobId } from "../rules/evaluation-batch.rules.ts";
import { microbatchMatchJobId } from "../rules/evaluation-microbatch.rules.ts";

/** Main's trace-trigger dedup: outlasts trace's 5-minute deferred origin window by a minute. */
const TRACE_EVALUATION_DEDUP_TTL_MS = 6 * 60 * 1000;
/** How long a retried attempt's job id still absorbs a resend once it has run. */
const RETRY_DEDUP_MARGIN_MS = 60 * 1000;
/** What one import command holds at most: enough to share its inserts, little enough to queue. */
const EVALUATIONS_PER_COMMAND = 1_000;
const CHARACTERS_PER_COMMAND = 4_000_000;
/** Names one batch of old evaluations on its way to the pipeline. */
const EVALUATION_IMPORT_KSUID_RESOURCE = "evalimport";

/**
 * evaluation_processing's own command senders, which exist only once the
 * pipeline is registered. A process that hosts none refuses by name rather
 * than failing on an undefined sender.
 */
export class EvaluationCommandDispatcherService {
  #commands: EventingCommands<EvaluationProcessingPipeline> | undefined;

  private constructor() {}

  static create(): EvaluationCommandDispatcherService {
    return new EvaluationCommandDispatcherService();
  }

  /** Binds the registered pipeline's senders. Called once, by the eventing module. */
  connect(commands: EventingCommands<EvaluationProcessingPipeline>): void {
    this.#commands = commands;
  }

  async reportEvaluation(data: ReportEvaluationCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no reportEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.reportEvaluation.send(data);
  }

  /** Sends old evaluations on in batches the queue can carry (ADR-289). */
  async importEvaluations({
    projectId,
    evaluations,
  }: {
    projectId: string;
    evaluations: readonly ReportEvaluationCommandData[];
  }): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no importEvaluations sender; this process hosts no evaluation pipeline",
      );
    }

    for (const batch of evaluationImportBatches(evaluations)) {
      await this.#commands.importEvaluations.send({
        tenantId: projectId,
        batchId: generate(EVALUATION_IMPORT_KSUID_RESOURCE).toString(),
        occurredAt: nowEpochMs(),
        evaluations: batch,
      });
    }
  }

  /** Ends a run as completed; its job id and event key make a resend the same completion. */
  async completeEvaluation(data: CompleteEvaluationCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no completeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.completeEvaluation.send(data);
  }

  async queueTraceEvaluation(data: ExecuteEvaluationCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no executeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.executeEvaluation.send(data, traceEvaluationSendOptions(data));
  }

  /** Sends a trace the micro-batch matched, at once, under a job id apart from its arrival's. */
  async sendMicrobatchMatch(data: ExecuteEvaluationCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no executeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.executeEvaluation.send(data, {
      delay: 0,
      deduplication: {
        makeId: microbatchMatchJobId,
        ttlMs: TRACE_EVALUATION_DEDUP_TTL_MS,
        shouldSurviveDispatch: true,
      },
    });
  }

  /**
   * Sends one batch window's item at once, keyed by its evaluation, window and trace (ADR-261).
   * A retry is keyed by its day too: the refused send's key outlives the cap that refused it.
   */
  async sendBatchItem(
    data: ExecuteEvaluationCommandData,
    retry: { retryDay?: string } = {},
  ): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no executeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.executeEvaluation.send(data, {
      delay: 0,
      deduplication: {
        makeId: (item) => batchItemJobId(item, retry),
        ttlMs: BATCH_ITEM_DEDUP_TTL_MS,
        shouldSurviveDispatch: true,
      },
    });
  }

  /** Sends one stored trace a backfill matched, keyed by its backfill and trace (ADR-277). */
  async sendBackfillItem(data: ExecuteEvaluationCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no executeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    await this.#commands.executeEvaluation.send(data, {
      delay: 0,
      deduplication: {
        makeId: backfillItemJobId,
        ttlMs: BACKFILL_ITEM_DEDUP_TTL_MS,
        shouldSurviveDispatch: true,
      },
    });
  }

  /** Sends `data`'s attempt again after `delayMs`; a redelivered send of it is absorbed. */
  async retryEvaluation({
    data,
    delayMs,
  }: {
    data: ExecuteEvaluationCommandData;
    delayMs: number;
  }): Promise<void> {
    if (!this.#commands) {
      throw new Error(
        "evaluation_processing registered no executeEvaluation sender; this process hosts no evaluation pipeline",
      );
    }

    const makeId = (payload: ExecuteEvaluationCommandData): string =>
      ExecuteEvaluationCommand.makeRetryJobId(payload);
    await this.#commands.executeEvaluation.send(data, {
      delay: delayMs,
      deduplication: {
        makeId,
        ttlMs: delayMs + RETRY_DEDUP_MARGIN_MS,
        shouldSurviveDispatch: true,
      },
    });
  }
}

/** The evaluations in order, cut where a command would pass a bound or cover too many weeks. */
function evaluationImportBatches(
  evaluations: readonly ReportEvaluationCommandData[],
): ReportEvaluationCommandData[][] {
  return historyBatches({
    items: evaluations,
    maxItems: EVALUATIONS_PER_COMMAND,
    maxCharacters: CHARACTERS_PER_COMMAND,
    charactersOf: (evaluation) => JSON.stringify(evaluation).length,
    timesMsOf: ({ occurredAt }) => [occurredAt],
  });
}

/** A thread-level monitor waits out the thread's idle window; a trace-level one keeps the delay. */
function traceEvaluationSendOptions(
  data: ExecuteEvaluationCommandData,
): QueueSendOptions<ExecuteEvaluationCommandData> {
  const makeId = (payload: ExecuteEvaluationCommandData): string =>
    ExecuteEvaluationCommand.makeJobId(payload);
  const idleMs = (data.threadIdleTimeout ?? 0) * 1000;

  if (idleMs > 0 && data.threadId) {
    return { delay: idleMs, deduplication: { makeId, ttlMs: idleMs, shouldSurviveDispatch: true } };
  }

  return {
    deduplication: { makeId, ttlMs: TRACE_EVALUATION_DEDUP_TTL_MS, shouldSurviveDispatch: true },
  };
}
