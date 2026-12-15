/**
 * A platform call's provider usage the ledger did not take on the call's own write, handed to the
 * worker to retry (ADR-193).
 * Spec: modules/model-provider/specs/model-provider-platform-spend.feature
 */
import { EventSchema } from "@langwatch/eventing";
import { gatewayProviderUsageSchema } from "@langwatch/gateway-contract";
import { z } from "zod";

export const MODEL_PROVIDER_PLATFORM_SPEND_PIPELINE_NAME = "model_provider_platform_spend" as const;
/** One aggregate per ledger request id, so a resend of one usage is one event. */
export const MODEL_PROVIDER_PLATFORM_USAGE_AGGREGATE_TYPE =
  "model_provider_platform_usage" as const;
export const PLATFORM_USAGE_WRITE_REQUESTED_EVENT_TYPE =
  "lw.model_provider.platform_usage.write_requested" as const;
export const PLATFORM_USAGE_WRITE_REQUESTED_EVENT_VERSION = "2026-12-04" as const;

/** A platform call's `GatewayProviderUsage`, as the queue and the outbox carry it. */
export const platformUsageEntrySchema = z.object({
  ...gatewayProviderUsageSchema.shape,
  requestId: z.string().startsWith("platform:"),
});

export const platformUsageWriteRequestSchema = z.object({
  entry: platformUsageEntrySchema,
});
export type PlatformUsageWriteRequest = z.infer<typeof platformUsageWriteRequestSchema>;

export const platformUsageWriteRequestedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(PLATFORM_USAGE_WRITE_REQUESTED_EVENT_TYPE),
  version: z.literal(PLATFORM_USAGE_WRITE_REQUESTED_EVENT_VERSION),
  data: platformUsageWriteRequestSchema,
});
export type PlatformUsageWriteRequestedEvent = z.infer<
  typeof platformUsageWriteRequestedEventSchema
>;
