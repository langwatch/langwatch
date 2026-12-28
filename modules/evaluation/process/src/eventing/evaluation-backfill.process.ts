/**
 * A backfill's clock: a scheduled singleton that each minute hands one tick to the outbox, which
 * sends one run per running backfill. Pure; the outbox carries the work. ADR-277.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const EVALUATION_BACKFILL_PROCESS_NAME = "onlineEvaluationBackfill" as const;
export const RUN_ONLINE_EVALUATION_BACKFILL_COMMAND_TYPE =
  "lw.evaluation.run_online_evaluation_backfill" as const;

/** One backfill's next minute of work. */
export const runOnlineEvaluationBackfillCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  backfillId: z.string().min(1),
  tickAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
});
export type RunOnlineEvaluationBackfillCommandData = z.infer<
  typeof runOnlineEvaluationBackfillCommandDataSchema
>;

export const backfillTickSchema = z.object({ scheduledFor: z.number().int() });

export const backfillClockStateSchema = z.object({ lastTickAt: z.number().nullable() });
type BackfillClockState = z.infer<typeof backfillClockStateSchema>;

export const BACKFILL_CLOCK_INITIAL_STATE: BackfillClockState = { lastTickAt: null };

type BackfillClockIntents = { tick: IntentSpec<typeof backfillTickSchema> };

/** Keyed by the wake, so a redelivered wake ticks once. */
export const backfillClockWake: WakeHandler<BackfillClockState, BackfillClockIntents> = (
  _state,
  ctx,
) => ({
  state: { lastTickAt: ctx.at },
  intents: [ctx.intent("tick", `tick:${ctx.at}`, { scheduledFor: ctx.at })],
});
