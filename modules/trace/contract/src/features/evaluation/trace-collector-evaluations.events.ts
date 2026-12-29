import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * An evaluation a collector body carried, recorded by trace and reported by evaluation from its
 * own side (T1 D1, 2026-10-08; R38 "evaluations received", §9).
 */
export const COLLECTOR_EVALUATION_RECEIVED_EVENT_TYPE =
  "lw.trace.collector_evaluation_received" as const;

/** One SDK evaluation as the collector door built it, its evaluator id already derived. */
const collectorEvaluationReceivedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  evaluationId: z.string().min(1),
  evaluatorId: z.string().min(1),
  evaluatorType: z.string(),
  evaluatorName: z.string().optional(),
  traceId: z.string().min(1),
  isGuardrail: z.boolean().optional(),
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().nullable(),
  passed: z.boolean().nullable(),
  label: z.string().nullable(),
  details: z.string().nullable(),
  error: z.string().nullable(),
  /** What the evaluator read; only the import door carries it. */
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  /** `backfill` on an imported evaluation: nothing reacts to it and it is not billed (ADR-289). */
  origin: z.literal("backfill").optional(),
  conversationId: z.string().min(1).optional(),
  occurredAt: z.number().int().nonnegative(),
});
export interface CollectorEvaluationReceivedEventDataSchema extends Named<
  typeof collectorEvaluationReceivedEventDataSchemaDefinition
> {}
export const collectorEvaluationReceivedEventDataSchema: CollectorEvaluationReceivedEventDataSchema =
  collectorEvaluationReceivedEventDataSchemaDefinition;
export type CollectorEvaluationReceivedEventData = z.infer<
  typeof collectorEvaluationReceivedEventDataSchema
>;
