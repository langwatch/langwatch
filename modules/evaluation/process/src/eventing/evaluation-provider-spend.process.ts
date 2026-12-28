import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import { z } from "zod";

import type {
  EvaluationUsageWriteRequest,
  evaluationUsageWriteRequestSchema,
} from "./evaluation-provider-spend.events.ts";

export const EVALUATION_PROVIDER_SPEND_PROCESS_NAME = "evaluationProviderSpend";
export const WRITE_EVALUATION_USAGE_INTENT = "writeEvaluationUsage" as const;

export const evaluationSpendStateSchema = z.object({
  requestedAt: z.number().nullable(),
});
type EvaluationSpendState = z.infer<typeof evaluationSpendStateSchema>;

export const EVALUATION_SPEND_INITIAL_STATE: EvaluationSpendState = { requestedAt: null };

type EvaluationSpendIntents = {
  writeEvaluationUsage: IntentSpec<typeof evaluationUsageWriteRequestSchema>;
};

/** One write per request id: a redelivered hand-off asks for nothing new. */
export const onEvaluationUsageWriteRequested: EventHandler<
  EvaluationSpendState,
  EvaluationUsageWriteRequest,
  EvaluationSpendIntents
> = (state, request, ctx) => ({
  state: { requestedAt: state.requestedAt ?? ctx.at },
  intents: [ctx.intent(WRITE_EVALUATION_USAGE_INTENT, request.entry.requestId, request)],
});
