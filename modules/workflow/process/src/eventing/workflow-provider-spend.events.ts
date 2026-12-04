/**
 * A workflow node's provider usage the ledger did not take on the run's own write, handed to the
 * worker to retry (ADR-193). Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import { EventSchema } from "@langwatch/eventing";
import { spendUsageSchema } from "@langwatch/gateway-contract";
import { z } from "zod";

export const WORKFLOW_PROVIDER_SPEND_PIPELINE_NAME = "workflow_provider_spend" as const;
/** One aggregate per ledger request id, so a resend of one usage is one event. */
export const WORKFLOW_PROVIDER_USAGE_AGGREGATE_TYPE = "workflow_provider_usage" as const;
export const PROVIDER_USAGE_WRITE_REQUESTED_EVENT_TYPE =
  "lw.workflow.provider_usage.write_requested" as const;
export const PROVIDER_USAGE_WRITE_REQUESTED_EVENT_VERSION = "2026-12-04" as const;

/** The gateway's `GatewayProviderUsage`, as the queue and the outbox carry it. */
export const workflowProviderUsageEntrySchema = z.object({
  requestId: z.string().startsWith("workflow:"),
  projectId: z.string().min(1),
  model: z.string().min(1),
  modelProviderId: z.string().optional(),
  requestType: z.string().min(1),
  usage: spendUsageSchema,
  durationMs: z.number().int().min(0).optional(),
  occurredAt: z.number().int(),
});
export type WorkflowProviderUsageEntry = z.infer<typeof workflowProviderUsageEntrySchema>;

export const providerUsageWriteRequestSchema = z.object({
  entry: workflowProviderUsageEntrySchema,
});
export type ProviderUsageWriteRequest = z.infer<typeof providerUsageWriteRequestSchema>;

export const providerUsageWriteRequestedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(PROVIDER_USAGE_WRITE_REQUESTED_EVENT_TYPE),
  version: z.literal(PROVIDER_USAGE_WRITE_REQUESTED_EVENT_VERSION),
  data: providerUsageWriteRequestSchema,
});
export type ProviderUsageWriteRequestedEvent = z.infer<
  typeof providerUsageWriteRequestedEventSchema
>;
