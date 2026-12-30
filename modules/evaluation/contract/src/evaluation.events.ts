import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  EVALUATION_ATTEMPT_FAILED_EVENT_TYPE,
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  EVALUATION_SCHEDULED_EVENT_TYPE,
  EVALUATION_STARTED_EVENT_TYPE,
} from "./evaluation-event.constants.ts";
import { evaluationResultColumnsSchema } from "./evaluation.ts";

/**
 * Base metadata for evaluation events.
 */
const evaluationEventMetadataSchema = z
  .object({
    processingTraceparent: z.string().optional(),
  })
  .passthrough();

const evaluationEventSchema = z.object({
  id: z.string(),
  aggregateId: z.string(),
  aggregateType: z.literal("evaluation"),
  tenantId: z
    .string()
    .trim()
    .min(1, "[SECURITY] TenantId must be a non-empty string for tenant isolation")
    .brand<"TenantId">(),
  createdAt: z.number().int().nonnegative(),
  occurredAt: z.number().int().nonnegative(),
  type: z.string(),
  version: z.string().date(),
  data: z.unknown(),
  metadata: evaluationEventMetadataSchema.optional(),
  idempotencyKey: z.string().optional(),
});

/**
 * Evaluation scheduled event - emitted when an evaluation job is added to the queue.
 */
const evaluationScheduledEventDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
});
export interface EvaluationScheduledEventDataSchema extends Named<
  typeof evaluationScheduledEventDataSchemaDefinition
> {}
export const evaluationScheduledEventDataSchema: EvaluationScheduledEventDataSchema =
  evaluationScheduledEventDataSchemaDefinition;

const evaluationScheduledEventSchemaDefinition = z.object({
  ...evaluationEventSchema.shape,
  type: z.literal(EVALUATION_SCHEDULED_EVENT_TYPE),
  data: evaluationScheduledEventDataSchema,
  metadata: evaluationEventMetadataSchema.optional(),
});
export interface EvaluationScheduledEventSchema extends Named<
  typeof evaluationScheduledEventSchemaDefinition
> {}
export const evaluationScheduledEventSchema: EvaluationScheduledEventSchema =
  evaluationScheduledEventSchemaDefinition;

export type EvaluationScheduledEventData = z.infer<typeof evaluationScheduledEventDataSchema>;
export type EvaluationScheduledEvent = z.infer<typeof evaluationScheduledEventSchema>;

/**
 * Evaluation started event - emitted when an evaluation execution begins.
 */
const evaluationStartedEventDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
});
export interface EvaluationStartedEventDataSchema extends Named<
  typeof evaluationStartedEventDataSchemaDefinition
> {}
export const evaluationStartedEventDataSchema: EvaluationStartedEventDataSchema =
  evaluationStartedEventDataSchemaDefinition;

const evaluationStartedEventSchemaDefinition = z.object({
  ...evaluationEventSchema.shape,
  type: z.literal(EVALUATION_STARTED_EVENT_TYPE),
  data: evaluationStartedEventDataSchema,
  metadata: evaluationEventMetadataSchema.optional(),
});
export interface EvaluationStartedEventSchema extends Named<
  typeof evaluationStartedEventSchemaDefinition
> {}
export const evaluationStartedEventSchema: EvaluationStartedEventSchema =
  evaluationStartedEventSchemaDefinition;

export type EvaluationStartedEventData = z.infer<typeof evaluationStartedEventDataSchema>;
export type EvaluationStartedEvent = z.infer<typeof evaluationStartedEventSchema>;

/**
 * Evaluation completed event - emitted when an evaluation execution finishes.
 */
const evaluationCompletedEventDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable().optional(),
  passed: z.boolean().nullable().optional(),
  label: z.string().nullable().optional(),
  details: z.string().nullable().optional(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  errorDetails: z.string().nullable().optional(),
  costId: z.string().nullable().optional(),
  ...evaluationResultColumnsSchema.shape,
});
export interface EvaluationCompletedEventDataSchema extends Named<
  typeof evaluationCompletedEventDataSchemaDefinition
> {}
export const evaluationCompletedEventDataSchema: EvaluationCompletedEventDataSchema =
  evaluationCompletedEventDataSchemaDefinition;

const evaluationCompletedEventSchemaDefinition = z.object({
  ...evaluationEventSchema.shape,
  type: z.literal(EVALUATION_COMPLETED_EVENT_TYPE),
  data: evaluationCompletedEventDataSchema,
  metadata: evaluationEventMetadataSchema.optional(),
});
export interface EvaluationCompletedEventSchema extends Named<
  typeof evaluationCompletedEventSchemaDefinition
> {}
export const evaluationCompletedEventSchema: EvaluationCompletedEventSchema =
  evaluationCompletedEventSchemaDefinition;

export type EvaluationCompletedEventData = z.infer<typeof evaluationCompletedEventDataSchema>;
export type EvaluationCompletedEvent = z.infer<typeof evaluationCompletedEventSchema>;

/**
 * Evaluation reported event - emitted when a custom SDK evaluation is reported atomically.
 * Carries evaluator identity and results in a single event, avoiding ClickHouse
 * replica lag from two-event approaches.
 */
const evaluationReportedEventDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable().optional(),
  passed: z.boolean().nullable().optional(),
  label: z.string().nullable().optional(),
  details: z.string().nullable().optional(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  errorDetails: z.string().nullable().optional(),
  costId: z.string().nullable().optional(),
  /** The evaluator version that judged the run; absent on runs reported without one. */
  evaluatorVersion: z.number().int().positive().nullish(),
  /**
   * Whether an online evaluation ran after this evaluator when the result was recorded (ADR-254).
   * Absent where the producer did not check: the dependent subscriber then runs as before.
   */
  hasDependents: z.boolean().optional(),
  /** From an online evaluation the system created, not a member; not billed (ADR-266). */
  systemCreated: z.boolean().optional(),
  ...evaluationResultColumnsSchema.shape,
});
export interface EvaluationReportedEventDataSchema extends Named<
  typeof evaluationReportedEventDataSchemaDefinition
> {}
export const evaluationReportedEventDataSchema: EvaluationReportedEventDataSchema =
  evaluationReportedEventDataSchemaDefinition;

const evaluationReportedEventSchemaDefinition = z.object({
  ...evaluationEventSchema.shape,
  type: z.literal(EVALUATION_REPORTED_EVENT_TYPE),
  data: evaluationReportedEventDataSchema,
  metadata: evaluationEventMetadataSchema.optional(),
});
export interface EvaluationReportedEventSchema extends Named<
  typeof evaluationReportedEventSchemaDefinition
> {}
export const evaluationReportedEventSchema: EvaluationReportedEventSchema =
  evaluationReportedEventSchemaDefinition;

export type EvaluationReportedEventData = z.infer<typeof evaluationReportedEventDataSchema>;
export type EvaluationReportedEvent = z.infer<typeof evaluationReportedEventSchema>;

/**
 * An attempt failed because the evaluator service was not up, and another attempt is due at
 * `nextAttemptAt` (epoch ms). `attempt` counts from 1; `error` is safe to show the customer.
 */
const evaluationAttemptFailedEventDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().optional(),
  isGuardrail: z.boolean().optional(),
  attempt: z.number().int().positive(),
  error: z.string(),
  nextAttemptAt: z.number().int().nonnegative(),
});
export interface EvaluationAttemptFailedEventDataSchema extends Named<
  typeof evaluationAttemptFailedEventDataSchemaDefinition
> {}
export const evaluationAttemptFailedEventDataSchema: EvaluationAttemptFailedEventDataSchema =
  evaluationAttemptFailedEventDataSchemaDefinition;

const evaluationAttemptFailedEventSchemaDefinition = z.object({
  ...evaluationEventSchema.shape,
  type: z.literal(EVALUATION_ATTEMPT_FAILED_EVENT_TYPE),
  data: evaluationAttemptFailedEventDataSchema,
  metadata: evaluationEventMetadataSchema.optional(),
});
export interface EvaluationAttemptFailedEventSchema extends Named<
  typeof evaluationAttemptFailedEventSchemaDefinition
> {}
export const evaluationAttemptFailedEventSchema: EvaluationAttemptFailedEventSchema =
  evaluationAttemptFailedEventSchemaDefinition;

export type EvaluationAttemptFailedEventData = z.infer<
  typeof evaluationAttemptFailedEventDataSchema
>;
export type EvaluationAttemptFailedEvent = z.infer<typeof evaluationAttemptFailedEventSchema>;

/**
 * Union of all evaluation processing event types.
 */
export type EvaluationProcessingEvent =
  | EvaluationScheduledEvent
  | EvaluationStartedEvent
  | EvaluationCompletedEvent
  | EvaluationReportedEvent
  | EvaluationAttemptFailedEvent;
