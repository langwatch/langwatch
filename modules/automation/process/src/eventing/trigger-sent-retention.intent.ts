import { createLogger } from "@langwatch/observability";
import { nowEpochMs, Temporal } from "@langwatch/time";
import type { z } from "zod";

import type { TriggerSentRetentionRepository } from "../repositories/trigger-sent-retention.repository.ts";
import {
  TRIGGER_SENT_PRUNE_BATCH_PAUSE_MS,
  TRIGGER_SENT_PRUNE_BATCH_SIZE,
  TRIGGER_SENT_PRUNE_DEADLINE_MS,
  TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
  TRIGGER_SENT_RETENTION_MS,
  type triggerSentPruneSchema,
} from "./trigger-sent-retention.process.ts";

const logger = createLogger("langwatch:automation:trigger-sent-retention");

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Deletes expired TriggerSent rows in batches until a short batch, the run cap or the deadline. */
export function pruneTriggerSent({
  triggerSent,
  batchSize = TRIGGER_SENT_PRUNE_BATCH_SIZE,
  maxRowsPerRun = TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
  deadlineMs = TRIGGER_SENT_PRUNE_DEADLINE_MS,
  now = nowEpochMs,
  sleep = pause,
}: {
  triggerSent: Pick<TriggerSentRetentionRepository, "deleteExpiredBatch">;
  batchSize?: number;
  maxRowsPerRun?: number;
  deadlineMs?: number;
  now?: () => number;
  /** Overridable so a test does not wait out the pause between batches. */
  sleep?: (ms: number) => Promise<void>;
}): (input: z.infer<typeof triggerSentPruneSchema>) => Promise<void> {
  return async ({ scheduledFor }) => {
    const before = Temporal.Instant.fromEpochMilliseconds(scheduledFor - TRIGGER_SENT_RETENTION_MS);
    const deadline = now() + deadlineMs;
    let deleted = 0;
    let drained = false;
    while (deleted < maxRowsPerRun && now() < deadline) {
      const limit = Math.min(batchSize, maxRowsPerRun - deleted);
      const batch = await triggerSent.deleteExpiredBatch({ before, limit });
      deleted += batch;
      if (batch < limit) {
        drained = true;
        break;
      }
      await sleep(TRIGGER_SENT_PRUNE_BATCH_PAUSE_MS);
    }
    logger.info({ deleted, drained, scheduledFor }, "TriggerSent prune finished");
  };
}
