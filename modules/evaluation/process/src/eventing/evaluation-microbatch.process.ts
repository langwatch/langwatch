/**
 * The micro-batch's clock: a scheduled singleton that each minute hands one tick to the outbox,
 * and once an hour a prune of its dispatched rows. Pure; the outbox carries the work. ADR-246.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

import { MICROBATCH_TICK_MS } from "../rules/evaluation-microbatch.rules.ts";

export const EVALUATION_MICROBATCH_PIPELINE_NAME = "evaluation_microbatch" as const;
export const EVALUATION_MICROBATCH_PROCESS_NAME = "onlineEvaluationMicrobatch" as const;
export const RUN_ONLINE_EVALUATION_MICROBATCH_COMMAND_TYPE =
  "lw.evaluation.run_online_evaluation_microbatch" as const;

/** How often the dispatched outbox rows are pruned. */
export const MICROBATCH_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** One project's run for one tick; the tick is the command's time. */
export const runOnlineEvaluationMicrobatchCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export type RunOnlineEvaluationMicrobatchCommandData = z.infer<
  typeof runOnlineEvaluationMicrobatchCommandDataSchema
>;

export const microbatchTickSchema = z.object({ scheduledFor: z.number().int() });

export const microbatchClockStateSchema = z.object({
  lastTickAt: z.number().nullable(),
  lastPruneAt: z.number().nullable(),
});
type MicrobatchClockState = z.infer<typeof microbatchClockStateSchema>;

export const MICROBATCH_CLOCK_INITIAL_STATE: MicrobatchClockState = {
  lastTickAt: null,
  lastPruneAt: null,
};

export const MICROBATCH_CLOCK_EVERY_MS = MICROBATCH_TICK_MS;

type MicrobatchClockIntents = {
  tick: IntentSpec<typeof microbatchTickSchema>;
  prune: IntentSpec<typeof microbatchTickSchema>;
};

/** Keyed by the wake, so a redelivered wake ticks once. */
export const microbatchClockWake: WakeHandler<MicrobatchClockState, MicrobatchClockIntents> = (
  state,
  ctx,
) => {
  const prunable =
    state.lastPruneAt === null || ctx.at - state.lastPruneAt >= MICROBATCH_PRUNE_INTERVAL_MS;
  return {
    state: { lastTickAt: ctx.at, lastPruneAt: prunable ? ctx.at : state.lastPruneAt },
    intents: [
      ctx.intent("tick", `tick:${ctx.at}`, { scheduledFor: ctx.at }),
      ...(prunable ? [ctx.intent("prune", `prune:${ctx.at}`, { scheduledFor: ctx.at })] : []),
    ],
  };
};
