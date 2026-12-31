/**
 * The daily checks' clock: a scheduled singleton that each hour hands one tick to the outbox, which
 * sends one run per online evaluation whose checks of the UTC day are due. Pure. ADR-283.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const EVALUATION_DAILY_CHECK_PROCESS_NAME = "onlineEvaluationDailyCheck" as const;
export const RUN_ONLINE_EVALUATION_DAILY_CHECKS_COMMAND_TYPE =
  "lw.evaluation.run_online_evaluation_daily_checks" as const;

/** One evaluation's checks of one UTC day. */
export const runOnlineEvaluationDailyChecksCommandDataSchema = z.object({
  tenantId: z.string().min(1),
  monitorId: z.string().min(1),
  /** YYYY-MM-DD, in UTC. */
  day: z.string().min(1),
  tickAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
});
export type RunOnlineEvaluationDailyChecksCommandData = z.infer<
  typeof runOnlineEvaluationDailyChecksCommandDataSchema
>;

export const dailyCheckTickSchema = z.object({ scheduledFor: z.number().int() });

export const dailyCheckClockStateSchema = z.object({ lastTickAt: z.number().nullable() });
type DailyCheckClockState = z.infer<typeof dailyCheckClockStateSchema>;

export const DAILY_CHECK_CLOCK_INITIAL_STATE: DailyCheckClockState = { lastTickAt: null };

type DailyCheckClockIntents = { tick: IntentSpec<typeof dailyCheckTickSchema> };

/** Keyed by the wake, so a redelivered wake ticks once. */
export const dailyCheckClockWake: WakeHandler<DailyCheckClockState, DailyCheckClockIntents> = (
  _state,
  ctx,
) => ({
  state: { lastTickAt: ctx.at },
  intents: [ctx.intent("tick", `tick:${ctx.at}`, { scheduledFor: ctx.at })],
});
