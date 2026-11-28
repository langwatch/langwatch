/**
 * Automation's TriggerSent retention: a daily wake prunes fire rows past ninety days.
 * Spec: modules/automation/specs/trigger-sent-retention.feature.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const TRIGGER_SENT_RETENTION_PROCESS_NAME = "triggerSentRetention" as const;
export const TRIGGER_SENT_PRUNE_INTENT = "pruneTriggerSent" as const;
export const TRIGGER_SENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const TRIGGER_SENT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** One statement deletes at most this many rows, so no run holds a long lock. */
export const TRIGGER_SENT_PRUNE_BATCH_SIZE = 5_000;
/** A run stops here; the next day's wake carries on with the rest. */
export const TRIGGER_SENT_PRUNE_MAX_ROWS_PER_RUN = 200_000;
export const TRIGGER_SENT_PRUNE_MAX_ATTEMPTS = 8;
/** A full run of batches fits inside one lease. */
export const TRIGGER_SENT_PRUNE_LEASE_MS = 300_000;
/** The prune's own delivered outbox rows are kept a week for diagnosis. */
export const TRIGGER_SENT_PRUNE_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const triggerSentPruneSchema = z.object({ scheduledFor: z.number().int() });
export const triggerSentRetentionStateSchema = z.object({ lastPruneAt: z.number().nullable() });
type TriggerSentRetentionState = z.infer<typeof triggerSentRetentionStateSchema>;
export const TRIGGER_SENT_RETENTION_INITIAL_STATE: TriggerSentRetentionState = {
  lastPruneAt: null,
};

type TriggerSentRetentionIntents = {
  [TRIGGER_SENT_PRUNE_INTENT]: IntentSpec<typeof triggerSentPruneSchema>;
};

/** Every wake asks for a prune, so one that failed is retried on the next. */
export const triggerSentRetentionWake: WakeHandler<
  TriggerSentRetentionState,
  TriggerSentRetentionIntents
> = (_state, ctx) => ({
  state: { lastPruneAt: ctx.at },
  intents: [ctx.intent(TRIGGER_SENT_PRUNE_INTENT, `prune:${ctx.at}`, { scheduledFor: ctx.at })],
});
