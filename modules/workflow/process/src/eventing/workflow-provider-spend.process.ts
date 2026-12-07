import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import { z } from "zod";

import type {
  ProviderUsageWriteRequest,
  providerUsageWriteRequestSchema,
} from "./workflow-provider-spend.events.ts";

export const WORKFLOW_PROVIDER_SPEND_PROCESS_NAME = "workflowProviderSpend";
export const WRITE_PROVIDER_USAGE_INTENT = "writeProviderUsage" as const;

/** 5s doubling to a 30 minute cap: 21 attempts span 6 h 12 min 35 s, then the message is dead. */
export const WORKFLOW_PROVIDER_SPEND_MAX_ATTEMPTS = 21;

export function workflowProviderSpendRetryDelayMs({ attempt }: { attempt: number }): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempt - 1), 30 * 60 * 1000);
}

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
