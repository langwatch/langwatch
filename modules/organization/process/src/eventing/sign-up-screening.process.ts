/**
 * The daily sweep of the sign-up attempt store (ADR-223 decision 5): attempts older than 90 days
 * lose their address and name. Spec: specs/auth/sign-up-screening.feature
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME = "signUpAttemptSweep";
export const SIGN_UP_ATTEMPT_SWEEP_INTENT = "sweep";
export const SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const signUpAttemptSweepSchema = z.object({ scheduledFor: z.number().int() });
export const signUpAttemptSweepStateSchema = z.object({ lastSweepAt: z.number().nullable() });
type SignUpAttemptSweepState = z.infer<typeof signUpAttemptSweepStateSchema>;
export const SIGN_UP_ATTEMPT_SWEEP_INITIAL_STATE: SignUpAttemptSweepState = { lastSweepAt: null };

type SignUpAttemptSweepIntents = {
  [SIGN_UP_ATTEMPT_SWEEP_INTENT]: IntentSpec<typeof signUpAttemptSweepSchema>;
};

/** Pure and synchronous: the sweep itself is an intent, run behind the outbox lease. */
export const signUpAttemptSweepWake: WakeHandler<
  SignUpAttemptSweepState,
  SignUpAttemptSweepIntents
> = (_state, ctx) => ({
  state: { lastSweepAt: ctx.at },
  intents: [ctx.intent(SIGN_UP_ATTEMPT_SWEEP_INTENT, `sweep:${ctx.at}`, { scheduledFor: ctx.at })],
});
