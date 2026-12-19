import type { Named } from "@langwatch/module";
import { z } from "zod";

// 0 is the indefinite sentinel (INDEFINITE_RETENTION_DAYS): the row is kept, never aged out.
const retentionDaysSchema = z.number().int().nonnegative().optional();

const executeEvaluationCommandSchemaDefinition = z.object({
  projectId: z.string(),
  traceId: z.string(),
  evaluatorType: z.string(),
  settings: z.union([
    z.record(z.string(), z.unknown()),
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
  ]),
  mappings: z.record(z.string(), z.unknown()).nullable(),
  level: z.enum(["trace", "thread"]).optional(),
  workflowId: z.string().nullable().optional(),
  /** The evaluator a workflow run belongs to: its version names the workflow version to run. */
  evaluatorId: z.string().nullable().optional(),
  /** The evaluator version a code evaluator runs; absent, its latest. */
  evaluatorVersion: z.number().int().positive().nullable().optional(),
  idempotencyKey: z.string().optional(),
  /** The variables an online evaluation's statement selected; they replace the mappings. */
  variables: z.record(z.string(), z.unknown()).optional(),
  /** A dependent run's upstream result, added to the data the mappings build (ADR-254). */
  upstream: z.record(z.string(), z.unknown()).optional(),
});
export interface ExecuteEvaluationCommandSchema extends Named<
  typeof executeEvaluationCommandSchemaDefinition
> {}
export const executeEvaluationCommandSchema: ExecuteEvaluationCommandSchema =
  executeEvaluationCommandSchemaDefinition;

const upsertEvaluationRunCommandSchemaDefinition = z.object({
  tenantId: z.string(),
  data: z.unknown(),
  retentionDays: retentionDaysSchema,
});
export interface UpsertEvaluationRunCommandSchema extends Named<
  typeof upsertEvaluationRunCommandSchemaDefinition
> {}
export const upsertEvaluationRunCommandSchema: UpsertEvaluationRunCommandSchema =
  upsertEvaluationRunCommandSchemaDefinition;

export type ExecuteEvaluationCommand = z.infer<typeof executeEvaluationCommandSchema>;
export type UpsertEvaluationRunCommand = z.infer<typeof upsertEvaluationRunCommandSchema>;
