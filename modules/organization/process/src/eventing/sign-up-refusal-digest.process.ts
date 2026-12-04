/**
 * The 15-minute digest of refused sign-ups held back from their own posts (ADR-219 constants:
 * one summary per 15 minutes above 10 refusals). Spec: specs/auth/sign-up-screening.feature
 */
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME = "signUpRefusalDigest";
export const SIGN_UP_REFUSAL_DIGEST_INTENT = "digest";
export const SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS = 15 * 60 * 1000;

export const signUpRefusalDigestSchema = z.object({ scheduledFor: z.number().int() });
export const signUpRefusalDigestStateSchema = z.object({ lastDigestAt: z.number().nullable() });
type SignUpRefusalDigestState = z.infer<typeof signUpRefusalDigestStateSchema>;
export const SIGN_UP_REFUSAL_DIGEST_INITIAL_STATE: SignUpRefusalDigestState = {
  lastDigestAt: null,
};

type SignUpRefusalDigestIntents = {
  [SIGN_UP_REFUSAL_DIGEST_INTENT]: IntentSpec<typeof signUpRefusalDigestSchema>;
};

/** Pure and synchronous: the post itself is an intent, run behind the outbox lease. */
export const signUpRefusalDigestWake: WakeHandler<
  SignUpRefusalDigestState,
  SignUpRefusalDigestIntents
> = (_state, ctx) => ({
  state: { lastDigestAt: ctx.at },
  intents: [
    ctx.intent(SIGN_UP_REFUSAL_DIGEST_INTENT, `digest:${ctx.at}`, { scheduledFor: ctx.at }),
  ],
});
