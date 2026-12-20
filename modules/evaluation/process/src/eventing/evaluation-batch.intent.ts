import { createLogger } from "@langwatch/observability";

import {
  EVALUATION_BATCH_PROCESS_NAME,
  type RunOnlineEvaluationBatchCommandData,
} from "./evaluation-batch.process.ts";

const logger = createLogger("langwatch:evaluation:batch-clock");

/** Dispatched outbox rows are bookkeeping once sent: a day of them is kept. */
const DISPATCHED_ROW_RETENTION_MS = 24 * 60 * 60 * 1000;

export type BatchTickDeps = Readonly<{
  /** The runs due at the tick: one per batch evaluation with a closed window not yet run. */
  findDueRuns: (input: { nowMs: number }) => Promise<RunOnlineEvaluationBatchCommandData[]>;
  /** Sends one evaluation's run; the evaluation and its latest due window key it. */
  sendRun: (data: RunOnlineEvaluationBatchCommandData) => Promise<void>;
}>;

/** One run per evaluation with a window due; a send that fails throws, so the outbox retries. */
export function runBatchTick(
  deps: BatchTickDeps,
): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    const runs = await deps.findDueRuns({ nowMs: scheduledFor });
    const sent = await Promise.allSettled(runs.map((run) => deps.sendRun(run)));
    const failed = sent.filter((outcome) => outcome.status === "rejected").length;
    if (failed > 0) {
      throw new Error(`The batch tick could not send ${failed} of ${runs.length} runs`);
    }
    if (runs.length > 0) logger.debug({ runs: runs.length }, "Batch tick sent");
  };
}

export function runBatchPrune({
  deleteDispatchedBefore,
}: {
  deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
}): (payload: { scheduledFor: number }) => Promise<void> {
  return async ({ scheduledFor }): Promise<void> => {
    try {
      await deleteDispatchedBefore({
        processName: EVALUATION_BATCH_PROCESS_NAME,
        before: scheduledFor - DISPATCHED_ROW_RETENTION_MS,
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "The batch clock's outbox retention failed",
      );
    }
  };
}
