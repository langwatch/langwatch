import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import type { OrganizationInboxClaimRefusedEventData } from "@langwatch/organization-contract";
import { z } from "zod";

export const INBOX_CLAIM_PROCESS_NAME = "inboxClaimDeactivation" as const;
export const INBOX_CLAIM_DEACTIVATE_INTENT = "deactivate" as const;
/** A deactivation user keeps refusing (its last active operator) is retired after this, logged. */
export const INBOX_CLAIM_DEACTIVATE_MAX_ATTEMPTS = 5;

/** Per refused account: when its first refusal arrived. */
export const inboxClaimProcessStateSchema = z.object({ refusedAt: z.number().nullable() });
type InboxClaimProcessState = z.infer<typeof inboxClaimProcessStateSchema>;

export const INBOX_CLAIM_PROCESS_INITIAL_STATE: InboxClaimProcessState = { refusedAt: null };

export const inboxClaimDeactivateIntentSchema = z.object({ userId: z.string().min(1) });

type InboxClaimIntents = { deactivate: IntentSpec<typeof inboxClaimDeactivateIntentSchema> };

/**
 * An account's first refusal asks for one deactivation, run behind the outbox so it never nests
 * in user's recording; a repeated or replayed refusal asks nothing (ADR-221 v11).
 */
export const inboxClaimRefused: EventHandler<
  InboxClaimProcessState,
  OrganizationInboxClaimRefusedEventData,
  InboxClaimIntents
> = (state, refusal, ctx) => {
  if (state.refusedAt !== null) return { state };
  return {
    state: { refusedAt: ctx.at },
    intents: [
      ctx.intent(INBOX_CLAIM_DEACTIVATE_INTENT, `deactivate:${refusal.userId}`, {
        userId: refusal.userId,
      }),
    ],
  };
};
