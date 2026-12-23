import type { IntentSpec, WakeHandler } from "@langwatch/eventing";
/**
 * The outbox a judge call's priced fact waits in when the queue did not take it: the worker sends
 * it again with backoff, and one that never lands ends dead (ADR-250 decision 10).
 * Spec: modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { instantEvalJudgeSpendPricedEventDataSchema } from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

export const INSTANT_EVAL_JUDGE_SPEND_PROCESS_NAME = "instantEvalJudgeSpend" as const;
export const RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT = "recordInstantEvalJudgeSpend" as const;
export const INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT = "pruneInstantEvalJudgeSpend" as const;
/** Recorded rows are kept two days for diagnosis, then pruned daily, as the audit outboxes are. */
export const INSTANT_EVAL_JUDGE_SPEND_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;
export const INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const instantEvalJudgeSpendPruneSchema = z.object({ scheduledFor: z.number().int() });
export const instantEvalJudgeSpendStateSchema = z.object({ lastPruneAt: z.number().nullable() });
type InstantEvalJudgeSpendState = z.infer<typeof instantEvalJudgeSpendStateSchema>;
export const INSTANT_EVAL_JUDGE_SPEND_INITIAL_STATE: InstantEvalJudgeSpendState = {
  lastPruneAt: null,
};

type InstantEvalJudgeSpendIntents = {
  [RECORD_INSTANT_EVAL_JUDGE_SPEND_INTENT]: IntentSpec<
    typeof instantEvalJudgeSpendPricedEventDataSchema
  >;
  [INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT]: IntentSpec<typeof instantEvalJudgeSpendPruneSchema>;
};

export const instantEvalJudgeSpendPruneWake: WakeHandler<
  InstantEvalJudgeSpendState,
  InstantEvalJudgeSpendIntents
> = (_state, ctx) => ({
  state: { lastPruneAt: ctx.at },
  intents: [
    ctx.intent(INSTANT_EVAL_JUDGE_SPEND_PRUNE_INTENT, `prune:${ctx.at}`, { scheduledFor: ctx.at }),
  ],
});
