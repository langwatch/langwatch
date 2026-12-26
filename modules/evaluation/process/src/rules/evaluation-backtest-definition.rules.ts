/** What a background backtest judges and what ended it, as its events and its row hold them. */
import { isDeepStrictEqual } from "node:util";

import { onlineEvaluationBacktestInputSchema } from "@langwatch/evaluation-contract";
import {
  codeEvaluatorConfigSchema,
  evaluatorTypeAliasOfVersion,
  judgeAsSaved,
  type NamedJudge,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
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

/** The two names of the conversation level read as one. */
const levelOf = (level: string): string => (level === "thread" ? "conversation" : level);

/** The judge of a saved evaluation, named as a draft names it. */
function judgeOf({ checkType, evaluator, parameters }: MonitorWithEvaluator): NamedJudge {
  if (!evaluator) return { evaluatorType: checkType, settings: parameters };
  const { type, config, engine, workflowId } = evaluator;
  const alias = evaluatorTypeAliasOfVersion({
    type,
    config,
    engine,
    evaluatorId: evaluator.id,
    workflowId,
  });
  const { settings, code, inputs, outputs } = z.looseObject({}).catch({}).parse(config);
  const program = codeEvaluatorConfigSchema.safeParse({ code, inputs, outputs });
  return {
    evaluatorType: alias.kind === "alias" ? alias.evaluatorType : checkType,
    settings,
    engine,
    ...(program.success ? { code: program.data } : {}),
  };
}

/** Whether an evaluation was saved from this draft: the same query, level and judge. */
export function isDraftSavedAs({
  draft,
  monitor,
}: {
  draft: EvaluationBacktestDefinition["draft"];
  monitor: MonitorWithEvaluator;
}): boolean {
  const asSaved = (judge: NamedJudge) =>
    judgeAsSaved({ ...judge, isDecisionModel: isDecisionModelId });
  return (
    // A save trims the statement the draft was sent with.
    draft.query.trim() === monitor.query?.trim() &&
    levelOf(draft.level) === levelOf(monitor.level) &&
    isDeepStrictEqual(asSaved(draft), asSaved(judgeOf(monitor)))
  );
}

/** The budget that ended a run, and when it resets. */
export const evaluationBacktestSpentBudgetSchema = z.object({
  name: z.string(),
  resumesAt: z.string().nullable(),
});
export type EvaluationBacktestSpentBudget = z.infer<typeof evaluationBacktestSpentBudgetSchema>;
