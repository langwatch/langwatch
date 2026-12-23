/**
 * The outbox a priced fact waits in when the queue did not take it: the worker sends it again with
 * backoff, and one that never lands ends dead (ADR-250 decision 10).
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import type { piiRedactionSpendPricedEventDataSchema } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
import { z } from "zod";

export const PII_REDACTION_SPEND_PROCESS_NAME = "piiRedactionSpend" as const;
export const RECORD_PII_REDACTION_SPEND_INTENT = "recordPiiRedactionSpend" as const;
export const PII_REDACTION_SPEND_PRUNE_INTENT = "prunePiiRedactionSpend" as const;
/** Recorded rows are kept two days for diagnosis, then pruned daily, as the audit outboxes are. */
export const PII_REDACTION_SPEND_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
export const PII_REDACTION_SPEND_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const piiRedactionSpendPruneSchema = z.object({ scheduledFor: z.number().int() });
export const piiRedactionSpendStateSchema = z.object({ lastPruneAt: z.number().nullable() });
type PiiRedactionSpendState = z.infer<typeof piiRedactionSpendStateSchema>;
export const PII_REDACTION_SPEND_INITIAL_STATE: PiiRedactionSpendState = { lastPruneAt: null };

type PiiRedactionSpendIntents = {
  [RECORD_PII_REDACTION_SPEND_INTENT]: IntentSpec<typeof piiRedactionSpendPricedEventDataSchema>;
  [PII_REDACTION_SPEND_PRUNE_INTENT]: IntentSpec<typeof piiRedactionSpendPruneSchema>;
};

export const piiRedactionSpendPruneWake: WakeHandler<
  PiiRedactionSpendState,
  PiiRedactionSpendIntents
> = (_state, ctx) => ({
  state: { lastPruneAt: ctx.at },
  intents: [
    ctx.intent(PII_REDACTION_SPEND_PRUNE_INTENT, `prune:${ctx.at}`, { scheduledFor: ctx.at }),
  ],
});
