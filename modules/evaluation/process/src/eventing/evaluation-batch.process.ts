/**
 * The batch level's clock: a scheduled singleton that each minute hands one tick to the outbox,
 * which sends one run per batch evaluation with a window due. Pure; the outbox carries the work.
 * ADR-261.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

import { BATCH_TICK_MS } from "../rules/evaluation-batch.rules.ts";

export const EVALUATION_BATCH_PIPELINE_NAME = "evaluation_batch" as const;
export const EVALUATION_BATCH_PROCESS_NAME = "onlineEvaluationBatch" as const;
export const RUN_ONLINE_EVALUATION_BATCH_COMMAND_TYPE =
  "lw.evaluation.run_online_evaluation_batch" as const;

/** How often the dispatched outbox rows are pruned. */
export const BATCH_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** One evaluation's run, up to the latest window the clock saw due. */
export const runOnlineEvaluationBatchCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  monitorId: z.string().min(1),
  dueEndMs: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
});
export type RunOnlineEvaluationBatchCommandData = z.infer<
  typeof runOnlineEvaluationBatchCommandDataSchema
>;

export const batchTickSchema = z.object({ scheduledFor: z.number().int() });

export const batchClockStateSchema = z.object({
  lastTickAt: z.number().nullable(),
  lastPruneAt: z.number().nullable(),
});
type BatchClockState = z.infer<typeof batchClockStateSchema>;

export const BATCH_CLOCK_INITIAL_STATE: BatchClockState = { lastTickAt: null, lastPruneAt: null };

export const BATCH_CLOCK_EVERY_MS = BATCH_TICK_MS;

type BatchClockIntents = {
  tick: IntentSpec<typeof batchTickSchema>;
  prune: IntentSpec<typeof batchTickSchema>;
};

/** Keyed by the wake, so a redelivered wake ticks once. */
export const batchClockWake: WakeHandler<BatchClockState, BatchClockIntents> = (state, ctx) => {
  const prunable =
    state.lastPruneAt === null || ctx.at - state.lastPruneAt >= BATCH_PRUNE_INTERVAL_MS;
  return {
    state: { lastTickAt: ctx.at, lastPruneAt: prunable ? ctx.at : state.lastPruneAt },
    intents: [
      ctx.intent("tick", `tick:${ctx.at}`, { scheduledFor: ctx.at }),
      ...(prunable ? [ctx.intent("prune", `prune:${ctx.at}`, { scheduledFor: ctx.at })] : []),
    ],
  };
};
