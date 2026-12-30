import { defineCommand } from "@langwatch/eventing";

import {
  INSTANT_EVAL_JUDGE_OWN_MODEL_USAGE_AGGREGATE_TYPE,
  OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  ownModelUsageWriteRequestSchema,
} from "./instant-eval-judge-own-model-spend.events.ts";

/**
 * Hands one own decision model usage the ledger did not take to the worker. Keyed by its ledger
 * request id, so a resend or a crash replay of the same usage is one event.
 */
export const RequestOwnModelUsageWriteCommand = defineCommand({
  commandType: "lw.instant_eval_judge.own_model_usage.request_write",
  eventType: OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_TYPE,
  eventVersion: OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_VERSION,
  aggregateType: INSTANT_EVAL_JUDGE_OWN_MODEL_USAGE_AGGREGATE_TYPE,
  schema: ownModelUsageWriteRequestSchema,
  aggregateId: ({ entry }) => entry.requestId,
  idempotencyKey: ({ entry }) => `own_model_usage_write:${entry.requestId}`,
  makeJobId: ({ entry }) => `own_model_usage_write:${entry.requestId}`,
  spanAttributes: ({ entry }) => ({
    "payload.instant_eval_judge.own_model_usage.request_id": entry.requestId,
    "payload.instant_eval_judge.own_model_usage.model": entry.model,
  }),
});
