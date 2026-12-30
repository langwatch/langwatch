import type { EventHandler, IntentSpec } from "@langwatch/eventing";
import { z } from "zod";

import type {
  PlatformUsageWriteRequest,
  platformUsageWriteRequestSchema,
} from "./model-provider-platform-spend.events.ts";

export const MODEL_PROVIDER_PLATFORM_SPEND_PROCESS_NAME = "modelProviderPlatformSpend";
export const WRITE_PLATFORM_USAGE_INTENT = "writePlatformUsage" as const;

export const platformSpendStateSchema = z.object({
  requestedAt: z.number().nullable(),
});
type PlatformSpendState = z.infer<typeof platformSpendStateSchema>;

export const PLATFORM_SPEND_INITIAL_STATE: PlatformSpendState = { requestedAt: null };

type PlatformSpendIntents = {
  writePlatformUsage: IntentSpec<typeof platformUsageWriteRequestSchema>;
};

/** One write per request id: a redelivered hand-off asks for nothing new. */
export const onPlatformUsageWriteRequested: EventHandler<
  PlatformSpendState,
  PlatformUsageWriteRequest,
  PlatformSpendIntents
> = (state, request, ctx) => ({
  state: { requestedAt: state.requestedAt ?? ctx.at },
  intents: [ctx.intent(WRITE_PLATFORM_USAGE_INTENT, request.entry.requestId, request)],
});
