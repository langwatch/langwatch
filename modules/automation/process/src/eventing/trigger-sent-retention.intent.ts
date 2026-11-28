import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";
import type { z } from "zod";

import type { AutomationIntentRetentionRepository } from "../repositories/automation-intent-retention.repository.ts";
import type { TriggerSentRetentionRepository } from "../repositories/trigger-sent-retention.repository.ts";
import {
  TRIGGER_SENT_PRUNE_BATCH_SIZE,
  TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN,
  TRIGGER_SENT_PRUNE_ROW_RETENTION_MS,
  TRIGGER_SENT_RETENTION_MS,
  TRIGGER_SENT_RETENTION_PROCESS_NAME,
  type triggerSentPruneSchema,
} from "./trigger-sent-retention.process.ts";

const logger = createLogger("langwatch:automation:trigger-sent-retention");

/** Deletes expired TriggerSent rows batch by batch until a short batch or the run cap. */
export function pruneTriggerSent(deps: {
  triggerSent: TriggerSentRetentionRepository;
  retention: AutomationIntentRetentionRepository;
}): (input: z.infer<typeof triggerSentPruneSchema>) => Promise<void> {
  return async ({ scheduledFor }) => {
    const before = Temporal.Instant.fromEpochMilliseconds(scheduledFor - TRIGGER_SENT_RETENTION_MS);
    let deleted = 0;
    while (deleted < TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN) {
      const limit = Math.min(
        TRIGGER_SENT_PRUNE_BATCH_SIZE,
        TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN - deleted,
      );
      const batch = await deps.triggerSent.deleteExpiredBatch({ before, limit });
      deleted += batch;
      if (batch < limit) break;
    }
    if (deleted > 0) logger.info({ deleted }, "Pruned TriggerSent rows past retention");
    await deps.retention.deleteDispatchedBefore({
      processName: TRIGGER_SENT_RETENTION_PROCESS_NAME,
      before: scheduledFor - TRIGGER_SENT_PRUNE_ROW_RETENTION_MS,
    });
  };
}
