/**
 * The stuck-run sweep's clock: a scheduled singleton that every fifteen minutes hands one sweep
 * to the outbox, which ends the runs that stopped making progress. Pure; the outbox carries the
 * work. Spec: modules/evaluation/specs/evaluation-stuck-run-sweep.feature
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const EVALUATION_STUCK_RUN_PROCESS_NAME = "evaluationStuckRunSweep" as const;

export const stuckRunSweepSchema = z.object({ scheduledFor: z.number().int() });

export const stuckRunSweepStateSchema = z.object({ lastSweepAt: z.number().nullable() });
type StuckRunSweepState = z.infer<typeof stuckRunSweepStateSchema>;

export const STUCK_RUN_SWEEP_INITIAL_STATE: StuckRunSweepState = { lastSweepAt: null };

type StuckRunSweepIntents = { sweep: IntentSpec<typeof stuckRunSweepSchema> };

/** Keyed by the wake, so a redelivered wake sweeps once. */
export const stuckRunSweepWake: WakeHandler<StuckRunSweepState, StuckRunSweepIntents> = (
  _state,
  ctx,
) => ({
  state: { lastSweepAt: ctx.at },
  intents: [ctx.intent("sweep", `sweep:${ctx.at}`, { scheduledFor: ctx.at })],
});
