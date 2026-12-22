/**
 * An own decision model's provider usage the ledger did not take on the call's own write, handed
 * to the worker to retry (ADR-193).
 * Spec: modules/instant-eval-judge/specs/instant-eval-judge-own-model-spend.feature
 */
import { EventSchema } from "@langwatch/eventing";
import { gatewayProviderUsageSchema } from "@langwatch/gateway-contract";
import { z } from "zod";

export const INSTANT_EVAL_JUDGE_OWN_MODEL_SPEND_PIPELINE_NAME =
  "instant_eval_judge_own_model_spend" as const;
/** One aggregate per ledger request id, so a resend of one usage is one event. */
export const INSTANT_EVAL_JUDGE_OWN_MODEL_USAGE_AGGREGATE_TYPE =
  "instant_eval_judge_own_model_usage" as const;
export const OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_TYPE =
  "lw.instant_eval_judge.own_model_usage.write_requested" as const;
export const OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_VERSION = "2026-12-20" as const;

export const ownModelUsageEntrySchema = z.object({
  ...gatewayProviderUsageSchema.shape,
  requestId: z.string().startsWith("instant_eval_decision_model:"),
});

export const ownModelUsageWriteRequestSchema = z.object({
  entry: ownModelUsageEntrySchema,
});
export type OwnModelUsageWriteRequest = z.infer<typeof ownModelUsageWriteRequestSchema>;

export const ownModelUsageWriteRequestedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_TYPE),
  version: z.literal(OWN_MODEL_USAGE_WRITE_REQUESTED_EVENT_VERSION),
  data: ownModelUsageWriteRequestSchema,
});
export type OwnModelUsageWriteRequestedEvent = z.infer<
  typeof ownModelUsageWriteRequestedEventSchema
>;
