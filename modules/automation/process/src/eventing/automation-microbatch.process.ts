/**
 * The trigger micro-batch's clock: a scheduled singleton that each minute hands one tick to the
 * outbox, and once an hour a prune of its dispatched rows. Pure; the outbox carries the work.
 * ADR-246's clock on automation's own pipeline (actions.md 6.4).
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

import { TRIGGER_MICROBATCH_TICK_MS } from "../rules/automation-microbatch.rules.ts";

export const AUTOMATION_MICROBATCH_PIPELINE_NAME = "automation_microbatch" as const;
export const AUTOMATION_MICROBATCH_PROCESS_NAME = "triggerMicrobatch" as const;
export const RUN_TRIGGER_MICROBATCH_COMMAND_TYPE = "lw.automation.run_trigger_microbatch" as const;

/** How often the dispatched outbox rows are pruned. */
export const TRIGGER_MICROBATCH_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** One project's run for one tick; the tick is the command's time. */
export const runTriggerMicrobatchCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export type RunTriggerMicrobatchCommandData = z.infer<typeof runTriggerMicrobatchCommandDataSchema>;

export const triggerMicrobatchTickSchema = z.object({ scheduledFor: z.number().int() });

export const triggerMicrobatchClockStateSchema = z.object({
  lastTickAt: z.number().nullable(),
  lastPruneAt: z.number().nullable(),
});
type TriggerMicrobatchClockState = z.infer<typeof triggerMicrobatchClockStateSchema>;

export const TRIGGER_MICROBATCH_CLOCK_INITIAL_STATE: TriggerMicrobatchClockState = {
  lastTickAt: null,
  lastPruneAt: null,
};

export const TRIGGER_MICROBATCH_CLOCK_EVERY_MS = TRIGGER_MICROBATCH_TICK_MS;

type TriggerMicrobatchClockIntents = {
  tick: IntentSpec<typeof triggerMicrobatchTickSchema>;
  prune: IntentSpec<typeof triggerMicrobatchTickSchema>;
};

/** Keyed by the wake, so a redelivered wake ticks once. */
export const triggerMicrobatchClockWake: WakeHandler<
  TriggerMicrobatchClockState,
  TriggerMicrobatchClockIntents
> = (state, ctx) => {
  const prunable =
    state.lastPruneAt === null ||
    ctx.at - state.lastPruneAt >= TRIGGER_MICROBATCH_PRUNE_INTERVAL_MS;
  return {
    state: { lastTickAt: ctx.at, lastPruneAt: prunable ? ctx.at : state.lastPruneAt },
    intents: [
      ctx.intent("tick", `tick:${ctx.at}`, { scheduledFor: ctx.at }),
      ...(prunable ? [ctx.intent("prune", `prune:${ctx.at}`, { scheduledFor: ctx.at })] : []),
    ],
  };
};
