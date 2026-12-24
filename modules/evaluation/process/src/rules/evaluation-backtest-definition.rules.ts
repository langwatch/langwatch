/** What a background backtest judges and what ended it, as its events and its row hold them. */
import { onlineEvaluationBacktestInputSchema } from "@langwatch/evaluation-contract";
import { z } from "zod";

const draftInputShape = onlineEvaluationBacktestInputSchema.shape;

/** What a run judges, fixed when it starts: a page is found again from this alone. */
export const evaluationBacktestDefinitionSchema = z.object({
  draft: draftInputShape.draft,
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("dataset"),
      datasetId: z.string(),
      columns: z.record(z.string(), z.string()),
      expectedColumn: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("traces"),
      /** The window the start read, as two instants. */
      window: z.object({ from: z.string(), to: z.string() }),
      picks: z.array(z.object({ traceId: z.string(), conversationId: z.string().optional() })),
    }),
  ]),
});
export type EvaluationBacktestDefinition = z.infer<typeof evaluationBacktestDefinitionSchema>;

/** The budget that ended a run, and when it resets. */
export const evaluationBacktestSpentBudgetSchema = z.object({
  name: z.string(),
  resumesAt: z.string().nullable(),
});
export type EvaluationBacktestSpentBudget = z.infer<typeof evaluationBacktestSpentBudgetSchema>;
