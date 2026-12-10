import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * Why a run happened. Alerts read `online` only, pass rates `online` and `backfill`, and only
 * the review checks read `audit` (a stronger model re-judging a sample).
 */
export const EVALUATION_ORIGINS = ["online", "backfill", "audit"] as const;
export const evaluationOriginSchema = z.enum(EVALUATION_ORIGINS);
export type EvaluationOrigin = z.infer<typeof evaluationOriginSchema>;

/** The kind of evaluator that judged a run. */
export const EVALUATION_ENGINES = [
  "llm_judge",
  "decision",
  "agent",
  "code",
  "query",
  "specialised",
] as const;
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
  /** The reason code a judge gave for a fail. */
  reason: z.string().nullish(),
  /** The conversation (thread) the evaluated trace belongs to. */
  conversationId: z.string().nullish(),
  /** What the run cost, in US dollars. */
  costUsd: z.number().nonnegative().nullish(),
});
export interface EvaluationResultColumnsSchema extends Named<
  typeof evaluationResultColumnsSchemaDefinition
> {}
export const evaluationResultColumnsSchema: EvaluationResultColumnsSchema =
  evaluationResultColumnsSchemaDefinition;
export type EvaluationResultColumns = z.infer<typeof evaluationResultColumnsSchema>;
