import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import { z } from "zod";

import type {
  ProviderUsageWriteRequest,
  providerUsageWriteRequestSchema,
} from "./workflow-provider-spend.events.ts";

export const WORKFLOW_PROVIDER_SPEND_PROCESS_NAME = "workflowProviderSpend";
export const WRITE_PROVIDER_USAGE_INTENT = "writeProviderUsage" as const;

export const workflowProviderSpendStateSchema = z.object({
  requestedAt: z.number().nullable(),
});
type WorkflowProviderSpendState = z.infer<typeof workflowProviderSpendStateSchema>;

export const WORKFLOW_PROVIDER_SPEND_INITIAL_STATE: WorkflowProviderSpendState = {
  requestedAt: null,
};

type WorkflowProviderSpendIntents = {
  writeProviderUsage: IntentSpec<typeof providerUsageWriteRequestSchema>;
};

/** One write per request id: a redelivered hand-off asks for nothing new. */
export const onProviderUsageWriteRequested: EventHandler<
  WorkflowProviderSpendState,
  ProviderUsageWriteRequest,
  WorkflowProviderSpendIntents
> = (state, request, ctx) => ({
  state: { requestedAt: state.requestedAt ?? ctx.at },
  intents: [ctx.intent(WRITE_PROVIDER_USAGE_INTENT, request.entry.requestId, request)],
});
