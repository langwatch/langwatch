import type { IntentSpec, ProcessManagerApplier, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

import { isModelShutdownMailDue } from "../rules/model-shutdown-mail.rules.ts";
import {
  type ModelShutdownMailRunDeps,
  runModelShutdownMail,
} from "./ops-model-shutdown-mail.intent.ts";

/** Hourly, so the run passes on the first wake a day after the last one. */
const WAKE_INTERVAL_MS = 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

const scheduleStateSchema = z.object({
  /** Epoch ms of the last run this process asked for; null before the first. */
  lastRunAt: z.number().nullable(),
});
export type ModelShutdownMailScheduleState = z.infer<typeof scheduleStateSchema>;

const runSchema = z.object({ scheduledFor: z.number().int() });

type ModelShutdownMailIntents = {
  run: IntentSpec<typeof runSchema>;
};

/** The first wake runs at once; the intent is keyed by the UTC day, so a redelivery asks once. */
export const modelShutdownMailWake: WakeHandler<
  ModelShutdownMailScheduleState,
  ModelShutdownMailIntents
> = (state, ctx) => {
  const at = Math.max(ctx.at, ctx.now);
  if (!isModelShutdownMailDue({ at, lastRunAt: state.lastRunAt })) return { state };
  return {
    state: { lastRunAt: at },
    intents: [ctx.intent("run", `run:${Math.floor(at / DAY_MS)}`, { scheduledFor: at })],
  };
};

/** One instance for the whole deployment: a run walks every organization on a due model. */
export function modelShutdownMailPM(deps: ModelShutdownMailRunDeps): ProcessManagerApplier<never> {
  return (pm) =>
    pm
      .state(scheduleStateSchema, { lastRunAt: null })
      .schedule({ everyMs: WAKE_INTERVAL_MS })
      .onWake(modelShutdownMailWake)
      .intent("run", runSchema, runModelShutdownMail(deps))
      .outbox({ maxAttempts: 3, concurrency: 1, batchSize: 1, leaseDurationMs: 30 * 60 * 1000 });
}
