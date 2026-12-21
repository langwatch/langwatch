/**
 * Provider usage langevals reported that the ledger did not take on the call's own write, handed
 * to the worker to retry (ADR-193).
 * Spec: modules/evaluation/specs/evaluation-provider-spend.feature
 */
import { EventSchema } from "@langwatch/eventing";
import { gatewayProviderUsageSchema } from "@langwatch/gateway-contract";
import { z } from "zod";

export const EVALUATION_PROVIDER_SPEND_PIPELINE_NAME = "evaluation_provider_spend" as const;
/** One aggregate per ledger request id, so a resend of one usage is one event. */
export const EVALUATION_PROVIDER_USAGE_AGGREGATE_TYPE = "evaluation_provider_usage" as const;
export const EVALUATION_USAGE_WRITE_REQUESTED_EVENT_TYPE =
  "lw.evaluation.provider_usage.write_requested" as const;
export const EVALUATION_USAGE_WRITE_REQUESTED_EVENT_VERSION = "2026-12-20" as const;

export const evaluationUsageWriteRequestSchema = z.object({
  entry: gatewayProviderUsageSchema,
});
export type EvaluationUsageWriteRequest = z.infer<typeof evaluationUsageWriteRequestSchema>;

export const evaluationUsageWriteRequestedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_USAGE_WRITE_REQUESTED_EVENT_TYPE),
  version: z.literal(EVALUATION_USAGE_WRITE_REQUESTED_EVENT_VERSION),
  data: evaluationUsageWriteRequestSchema,
});
export type EvaluationUsageWriteRequestedEvent = z.infer<
  typeof evaluationUsageWriteRequestedEventSchema
>;
