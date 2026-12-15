import { defineCommand } from "@langwatch/eventing";

import {
  MODEL_PROVIDER_PLATFORM_USAGE_AGGREGATE_TYPE,
  PLATFORM_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  PLATFORM_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  platformUsageWriteRequestSchema,
} from "./model-provider-platform-spend.events.ts";

/**
 * Hands one platform call's usage the ledger did not take to the worker. Keyed by its ledger
 * request id, so a resend or a crash replay of the same usage is one event.
 */
export const RequestPlatformUsageWriteCommand = defineCommand({
  commandType: "lw.model_provider.platform_usage.request_write",
  eventType: PLATFORM_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  eventVersion: PLATFORM_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  aggregateType: MODEL_PROVIDER_PLATFORM_USAGE_AGGREGATE_TYPE,
  schema: platformUsageWriteRequestSchema,
  aggregateId: ({ entry }) => entry.requestId,
  idempotencyKey: ({ entry }) => `platform_usage_write:${entry.requestId}`,
  makeJobId: ({ entry }) => `platform_usage_write:${entry.requestId}`,
  spanAttributes: ({ entry }) => ({
    "payload.model_provider.platform_usage.request_id": entry.requestId,
    "payload.model_provider.platform_usage.model": entry.model,
  }),
});
