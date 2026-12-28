import { defineCommand } from "@langwatch/eventing";

import {
  EVALUATION_PROVIDER_USAGE_AGGREGATE_TYPE,
  EVALUATION_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  EVALUATION_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  evaluationUsageWriteRequestSchema,
} from "./evaluation-provider-spend.events.ts";

/**
 * Hands one langevals usage the ledger did not take to the worker. Keyed by its ledger request
 * id, so a resend or a crash replay of the same usage is one event.
 */
export const RequestEvaluationUsageWriteCommand = defineCommand({
  commandType: "lw.evaluation.provider_usage.request_write",
  eventType: EVALUATION_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  eventVersion: EVALUATION_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  aggregateType: EVALUATION_PROVIDER_USAGE_AGGREGATE_TYPE,
  schema: evaluationUsageWriteRequestSchema,
  aggregateId: ({ entry }) => entry.requestId,
  idempotencyKey: ({ entry }) => `evaluation_usage_write:${entry.requestId}`,
  makeJobId: ({ entry }) => `evaluation_usage_write:${entry.requestId}`,
  spanAttributes: ({ entry }) => ({
    "payload.evaluation.provider_usage.request_id": entry.requestId,
    "payload.evaluation.provider_usage.model": entry.model,
  }),
});
