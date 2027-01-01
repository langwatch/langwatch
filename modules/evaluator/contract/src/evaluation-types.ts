import { findPreconditionProblems } from "@langwatch/analytics-contract";
import type { Named } from "@langwatch/module";
import { checkPreconditionsSchema } from "@langwatch/trace-contract";
import { z } from "zod";

import {
  evaluatorsSchema,
  type EvaluationResult,
  type EvaluationResultError,
  type EvaluationResultSkipped,
} from "./evaluators.catalogue.ts";
import { isRetiredEvaluatorType } from "./evaluators.ts";

/** Main's `traces.getSampleTraces` check: a catalogue evaluator, a retired one or a custom one. */
const preconditionMatchInputSchemaDefinition = z.object({
  evaluatorType: evaluatorsSchema
    .keyof()
    .or(z.string().refine((type) => type.startsWith("custom/") || isRetiredEvaluatorType(type))),
  // The preview refuses what a run would hold, so it never shows a trace the run skips.
  preconditions: checkPreconditionsSchema.superRefine((preconditions, ctx) => {
    for (const problem of findPreconditionProblems(preconditions)) {
      ctx.addIssue({ code: "custom", path: [...problem.path], message: problem.message });
    }
  }),
});
export interface PreconditionMatchInputSchema extends Named<
  typeof preconditionMatchInputSchemaDefinition
> {}
export const preconditionMatchInputSchema: PreconditionMatchInputSchema =
  preconditionMatchInputSchemaDefinition;

const conversationSchemaDefinition = z.array(
  z.object({
    input: z.string().optional(),
    output: z.string().optional(),
  }),
);
export interface ConversationSchema extends Named<typeof conversationSchemaDefinition> {}
export const conversationSchema: ConversationSchema = conversationSchemaDefinition;

export type Conversation = z.infer<typeof conversationSchema>;

const evaluationInputSchemaDefinition = z.object({
  trace_id: z.string().optional().nullable(),
  evaluation_id: z.string().optional().nullable(),
  evaluator_id: z.string().optional().nullable(),
  name: z.string().optional().nullable(),
  data: z.object({}).passthrough().optional().nullable(),
  settings: z.object({}).passthrough().optional().nullable(),
  as_guardrail: z.boolean().optional().nullable().default(false),
});
export interface EvaluationInputSchema extends Named<typeof evaluationInputSchemaDefinition> {}
export const evaluationInputSchema: EvaluationInputSchema = evaluationInputSchemaDefinition;

export type EvaluationRESTParams = z.infer<typeof evaluationInputSchema>;

export type EvaluationRESTResult = (
  | EvaluationResult
  | EvaluationResultSkipped
  | Omit<EvaluationResultError, "traceback">
) & {
  passed?: boolean;
};
