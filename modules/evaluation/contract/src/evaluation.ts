import { EVALUATOR_ENGINE_KINDS } from "@langwatch/evaluator-contract";
import { KSUID_LAYOUTS } from "@langwatch/ksuid";
import type { Named } from "@langwatch/module";
import { z } from "zod";

export const evaluationStatusSchema = z.enum([
  "scheduled",
  "in_progress",
  "processed",
  "error",
  "skipped",
]);
export type EvaluationStatus = z.infer<typeof evaluationStatusSchema>;

const evaluationCostSchemaDefinition = z.object({
  amount: z.number(),
  currency: z.string(),
});
export interface EvaluationCostSchema extends Named<typeof evaluationCostSchemaDefinition> {}
export const evaluationCostSchema: EvaluationCostSchema = evaluationCostSchemaDefinition;
export type EvaluationCost = z.infer<typeof evaluationCostSchema>;

/**
 * Why a run happened. Alerts read `online` only, pass rates `online` and `backfill`, only the
 * review checks read `audit` (a stronger model re-judging a sample), and `evaluate` is a plain
 * call to the evaluate route, never an online run (ADR-245).
 */
export const EVALUATION_ORIGINS = ["online", "backfill", "audit", "evaluate"] as const;
export const evaluationOriginSchema = z.enum(EVALUATION_ORIGINS);
export type EvaluationOrigin = z.infer<typeof evaluationOriginSchema>;

/** The kind of evaluator that judged a run: the evaluator engine kinds (ADR-234). */
export const EVALUATION_ENGINES = EVALUATOR_ENGINE_KINDS;
export const evaluationEngineSchema = z.enum(EVALUATION_ENGINES);
export type EvaluationEngine = z.infer<typeof evaluationEngineSchema>;

/** What the judge read. */
export const EVALUATION_JUDGED_ON = ["text", "audio", "image"] as const;
export const evaluationJudgedOnSchema = z.enum(EVALUATION_JUDGED_ON);
export type EvaluationJudgedOn = z.infer<typeof evaluationJudgedOnSchema>;

/**
 * The result columns a run records beside its verdict; each absent or null when the run did
 * not record it. @see modules/evaluation/specs/evaluation-result-columns.feature
 */
const evaluationResultColumnsSchemaDefinition = z.object({
  origin: evaluationOriginSchema.nullish(),
  engine: evaluationEngineSchema.nullish(),
  judgedOn: evaluationJudgedOnSchema.nullish(),
  /** Why: a judge's reason code for a fail, an error's cause, or a skip's code. */
  reason: z.string().nullish(),
  /** The conversation (thread) the evaluated trace belongs to. */
  conversationId: z.string().nullish(),
  /** What the run cost, in US dollars. */
  costUsd: z.number().nonnegative().nullish(),
  /** The input tokens the run's LLM judge sent, cached ones included (ADR-249). */
  judgeInputTokens: z.number().int().nonnegative().nullish(),
  /** How many of those input tokens the prompt cache served. */
  judgeCacheReadTokens: z.number().int().nonnegative().nullish(),
  /** A batch item's window end, epoch milliseconds: its window's counts read it (ADR-261). */
  batchPeriodEnd: z.number().int().nullish(),
});
export interface EvaluationResultColumnsSchema extends Named<
  typeof evaluationResultColumnsSchemaDefinition
> {}
export const evaluationResultColumnsSchema: EvaluationResultColumnsSchema =
  evaluationResultColumnsSchemaDefinition;
export type EvaluationResultColumns = z.infer<typeof evaluationResultColumnsSchema>;

const evaluationRunDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().nullable(),
  traceId: z.string().nullable(),
  isGuardrail: z.boolean(),
  status: evaluationStatusSchema,
  score: z.number().nullable(),
  passed: z.boolean().nullable(),
  label: z.string().nullable(),
  details: z.string().nullable(),
  inputs: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  errorDetails: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Eventing's established wire shape intentionally uses this casing. */
  LastEventOccurredAt: z.number(),
  archivedAt: z.number().nullable(),
  scheduledAt: z.number().nullable(),
  startedAt: z.number().nullable(),
  completedAt: z.number().nullable(),
  costId: z.string().nullable(),
  /** Attempts that failed while the evaluator service was not up; absent reads as none. */
  attempts: z.number().int().nonnegative().optional(),
  lastAttemptAt: z.number().nullable().optional(),
  lastAttemptError: z.string().nullable().optional(),
  /** When the next attempt is due; null once the run ends. */
  nextAttemptAt: z.number().nullable().optional(),
  /**
   * KSUID byte layout of the stored row's ProjectionId; absent reads as
   * "v1-legacy" so a row written before the column keeps its id (#9575).
   */
  idLayout: z.enum(KSUID_LAYOUTS).optional(),
  /** The evaluator version that judged the run; null when it was reported without one. */
  evaluatorVersion: z.number().int().positive().nullable().optional(),
  /** The result columns above; null when the run did not record one. */
  origin: evaluationOriginSchema.nullable().optional(),
  engine: evaluationEngineSchema.nullable().optional(),
  judgedOn: evaluationJudgedOnSchema.nullable().optional(),
  reason: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
  costUsd: z.number().nonnegative().nullable().optional(),
  judgeInputTokens: z.number().int().nonnegative().nullable().optional(),
  judgeCacheReadTokens: z.number().int().nonnegative().nullable().optional(),
  batchPeriodEnd: z.number().int().nullable().optional(),
});
export interface EvaluationRunDataSchema extends Named<typeof evaluationRunDataSchemaDefinition> {}
export const evaluationRunDataSchema: EvaluationRunDataSchema = evaluationRunDataSchemaDefinition;
export type EvaluationRunData = z.infer<typeof evaluationRunDataSchema>;

/**
 * The evaluation state shown with a trace. This deliberately has a different
 * shape from the durable evaluation-run record: transports need the nested
 * timestamps and may omit the heavy inputs payload on a degraded read.
 */
const traceEvaluationDataSchemaDefinition = z.object({
  evaluationId: z.string(),
  evaluatorId: z.string(),
  evaluatorType: z.string(),
  evaluatorName: z.string().nullable(),
  traceId: z.string().nullable(),
  isGuardrail: z.boolean(),
  status: evaluationStatusSchema,
  score: z.number().nullable(),
  passed: z.boolean().nullable(),
  label: z.string().nullable(),
  details: z.string().nullable(),
  error: z.string().nullable(),
  inputs: z.record(z.string(), z.unknown()).nullable().optional(),
  /** The evaluator version that judged the run; null or absent when none was recorded. */
  evaluatorVersion: z.number().int().positive().nullable().optional(),
  timestamps: z.object({
    scheduledAt: z.number().nullable(),
    startedAt: z.number().nullable(),
    completedAt: z.number().nullable(),
  }),
  attempts: z.number().int().nonnegative().optional(),
  lastAttemptAt: z.number().nullable().optional(),
  lastAttemptError: z.string().nullable().optional(),
  nextAttemptAt: z.number().nullable().optional(),
});
export interface TraceEvaluationDataSchema extends Named<
  typeof traceEvaluationDataSchemaDefinition
> {}
export const traceEvaluationDataSchema: TraceEvaluationDataSchema =
  traceEvaluationDataSchemaDefinition;
export type TraceEvaluationData = z.infer<typeof traceEvaluationDataSchema>;

const evaluationSummarySchemaDefinition = evaluationRunDataSchema.pick({
  evaluationId: true,
  evaluatorId: true,
  evaluatorType: true,
  evaluatorName: true,
  traceId: true,
  isGuardrail: true,
  status: true,
  score: true,
  passed: true,
  label: true,
});
export interface EvaluationSummarySchema extends Named<typeof evaluationSummarySchemaDefinition> {}
export const evaluationSummarySchema: EvaluationSummarySchema = evaluationSummarySchemaDefinition;
export type EvaluationSummary = z.infer<typeof evaluationSummarySchema>;

const evaluationExecutionResultSchemaDefinition = z.object({
  status: z.enum(["processed", "error", "skipped"]),
  score: z.number().optional(),
  passed: z.boolean().optional(),
  label: z.string().optional(),
  details: z.string().optional(),
  /** A judge's reason code for a fail (ADR-240), an error's known cause, or a skip's code. */
  reason: z.string().optional(),
  error: z.string().optional(),
  errorDetails: z.string().optional(),
  cost: evaluationCostSchema.optional(),
  /** The input tokens an LLM judge sent, cached ones included, and those the cache served. */
  judgeTokens: z
    .object({ input: z.number().int().nonnegative(), cacheRead: z.number().int().nonnegative() })
    .optional(),
  /** What the judge read beside text; absent when it read text alone. */
  judgedOn: evaluationJudgedOnSchema.optional(),
  evaluationThreadId: z.string().optional(),
  inputs: z.record(z.string(), z.unknown()).optional(),
  /** A skip the trace itself caused (no thread_id, errored with no I/O): the evaluator never ran
   * and an online run records nothing for it (#6835). An evaluator's own skip leaves it unset. */
  notEvaluatable: z.literal(true).optional(),
});
export interface EvaluationExecutionResultSchema extends Named<
  typeof evaluationExecutionResultSchemaDefinition
> {}
export const evaluationExecutionResultSchema: EvaluationExecutionResultSchema =
  evaluationExecutionResultSchemaDefinition;
export type EvaluationExecutionResult = z.infer<typeof evaluationExecutionResultSchema>;

/**
 * A verdict (passed/score) is only real when the evaluator completed. Errored
 * runs' verdicts never reach analytics/triggers/stored rows. @see #6833
 */

export type TerminalEvaluationStatus = "processed" | "error" | "skipped";

export function deriveVerdictPassed(data: {
  status: TerminalEvaluationStatus;
  passed?: boolean | null;
}): boolean | null {
  return data.status === "processed" ? (data.passed ?? null) : null;
}

export function deriveVerdictScore(data: {
  status: TerminalEvaluationStatus;
  score?: number | null;
}): number | null {
  if (data.status !== "processed") return null;
  return typeof data.score === "number" ? data.score : null;
}
