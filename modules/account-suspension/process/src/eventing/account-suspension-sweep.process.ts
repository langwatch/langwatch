/**
 * The sweep that finishes a suspension left part way (ADR-209, decision 13): every five minutes
 * a wake asks for one sweep, keyed by the wake, so a redelivered wake asks once.
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const ACCOUNT_SUSPENSION_SWEEP_PROCESS_NAME = "accountSuspensionSweep";

export const ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** Outbox rows are bookkeeping, one per tick, pruned like every recurring process's. */
export const ACCOUNT_SUSPENSION_SWEEP_ROW_RETENTION_MS = 24 * 60 * 60 * 1000;

export const accountSuspensionSweepSchema = z.object({ scheduledFor: z.number().int() });

export const accountSuspensionSweepStateSchema = z.object({ lastSweepAt: z.number().nullable() });
type AccountSuspensionSweepState = z.infer<typeof accountSuspensionSweepStateSchema>;

type AccountSuspensionSweepIntents = { sweep: IntentSpec<typeof accountSuspensionSweepSchema> };

export const accountSuspensionSweepWake: WakeHandler<
  AccountSuspensionSweepState,
  AccountSuspensionSweepIntents
> = (_state, ctx) => ({
  state: { lastSweepAt: ctx.at },
  intents: [ctx.intent("sweep", `sweep:${ctx.at}`, { scheduledFor: ctx.at })],
});
