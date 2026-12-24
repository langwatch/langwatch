import { defineCommand } from "@langwatch/eventing";

import {
  PROVIDER_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  PROVIDER_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  providerUsageWriteRequestSchema,
  WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE,
} from "./workflow-provider-spend.events.ts";

/**
 * Hands one usage the ledger did not take to the worker. Keyed by its ledger request id, so a
 * resend, a crash replay or an operator's re-entry of the same usage is one event.
 */
export const RequestProviderUsageWriteCommand = defineCommand({
  commandType: "lw.workflow.provider_usage.request_write",
  eventType: PROVIDER_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  eventVersion: PROVIDER_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  aggregateType: WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE,
  schema: providerUsageWriteRequestSchema,
  aggregateId: ({ entry }) => entry.requestId,
  idempotencyKey: ({ entry }) => `provider_usage_write:${entry.requestId}`,
  makeJobId: ({ entry }) => `provider_usage_write:${entry.requestId}`,
  spanAttributes: ({ entry }) => ({
    "payload.workflow.provider_usage.request_id": entry.requestId,
    "payload.workflow.provider_usage.model": entry.model,
  }),
});
