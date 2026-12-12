import type { Named } from "@langwatch/module";
/**
 * How an evaluator judges: one engine per evaluator version, a union on `kind`. The legacy
 * `evaluatorType` stays the public alias REST, the SDKs and MCP read (evaluator-engine-alias.ts).
 * @see dev/docs/adr/234-evaluator-engine-union.md
 */
import { z } from "zod";

export const EVALUATOR_ENGINE_KINDS = [
  "llm_judge",
  "decision",
  "agent",
  "code",
  "query",
  "specialised",
] as const;
export const evaluatorEngineKindSchema = z.enum(EVALUATOR_ENGINE_KINDS);
export type EvaluatorEngineKind = z.infer<typeof evaluatorEngineKindSchema>;

/** What a judge answers: a verdict, a number or one of a list of labels. */
export const evaluatorJudgeResultTypeSchema = z.enum(["pass_fail", "score", "category"]);
export type EvaluatorJudgeResultType = z.infer<typeof evaluatorJudgeResultTypeSchema>;

/** Where a code engine's program lives: inline on the evaluator, or a workflow it wraps. */
export const evaluatorCodeSourceSchema = z.enum(["inline", "workflow"]);
export type EvaluatorCodeSource = z.infer<typeof evaluatorCodeSourceSchema>;

/** Unknown keys are dropped, not refused, so an older reader parses what a newer writer adds. */
const evaluatorEngineSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("llm_judge"), resultType: evaluatorJudgeResultTypeSchema }),
  z.object({ kind: z.literal("decision"), resultType: evaluatorJudgeResultTypeSchema }),
  z.object({ kind: z.literal("agent"), resultType: evaluatorJudgeResultTypeSchema }),
  z.object({ kind: z.literal("code"), source: evaluatorCodeSourceSchema }),
  z.object({ kind: z.literal("query") }),
  z.object({ kind: z.literal("specialised"), evaluatorType: z.string().min(1) }),
]);
export interface EvaluatorEngineSchema extends Named<typeof evaluatorEngineSchemaDefinition> {}
export const evaluatorEngineSchema: EvaluatorEngineSchema = evaluatorEngineSchemaDefinition;
export type EvaluatorEngine = z.infer<typeof evaluatorEngineSchema>;
