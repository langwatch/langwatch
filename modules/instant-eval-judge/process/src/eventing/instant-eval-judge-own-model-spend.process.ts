import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import { z } from "zod";

import type {
  OwnModelUsageWriteRequest,
  ownModelUsageWriteRequestSchema,
} from "./instant-eval-judge-own-model-spend.events.ts";

export const INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PROCESS_NAME = "instantEvalJudgeOwnModelSpend";
export const WRITE_OWN_MODEL_USAGE_INTENT = "writeOwnModelUsage" as const;

export const ownModelSpendStateSchema = z.object({
  requestedAt: z.number().nullable(),
});
type OwnModelSpendState = z.infer<typeof ownModelSpendStateSchema>;

export const OWN_MODEL_SPEND_INITIAL_STATE: OwnModelSpendState = { requestedAt: null };

type OwnModelSpendIntents = {
  writeOwnModelUsage: IntentSpec<typeof ownModelUsageWriteRequestSchema>;
};

/** One write per request id: a redelivered hand-off asks for nothing new. */
export const onOwnModelUsageWriteRequested: EventHandler<
  OwnModelSpendState,
  OwnModelUsageWriteRequest,
  OwnModelSpendIntents
> = (state, request, ctx) => ({
  state: { requestedAt: state.requestedAt ?? ctx.at },
  intents: [ctx.intent(WRITE_OWN_MODEL_USAGE_INTENT, request.entry.requestId, request)],
});
