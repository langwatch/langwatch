/** What a background backtest judges and what ended it, as its events and its row hold them. */
import { isDeepStrictEqual } from "node:util";

import { onlineEvaluationBacktestInputSchema } from "@langwatch/evaluation-contract";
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

/** The answers an engine fails on; none listed reads as absent, as a save stores it. */
function failOnOf(engine: EvaluationBacktestDefinition["draft"]["engine"]): readonly string[] {
  return engine !== null && "failOn" in engine ? (engine.failOn ?? []) : [];
}

/** The two names of the conversation level read as one. */
const levelOf = (level: string): string => (level === "thread" ? "conversation" : level);

function judgesAlike({
  draft,
  monitor: { checkType, evaluator, parameters },
}: {
  draft: EvaluationBacktestDefinition["draft"];
  monitor: MonitorWithEvaluator;
}): boolean {
  // A workflow is saved under one check type and tested as `custom/<workflowId>`.
  const isWorkflow = checkType === "workflow" && draft.evaluatorType.startsWith("custom/");
  if (!isWorkflow && draft.evaluatorType !== checkType) return false;
  const saved = evaluator ? z.object({ settings: z.unknown() }).safeParse(evaluator.config) : null;
  const settings = saved ? saved.data?.settings : parameters;
  if (!isDeepStrictEqual(draft.settings, settings ?? {})) return false;
  // Without a stored engine the saved evaluation's failing answers are not known.
  return (
    !evaluator?.engine || isDeepStrictEqual(failOnOf(draft.engine), failOnOf(evaluator.engine))
  );
}

/** Whether an evaluation was saved from this draft: the same query, level and judge. */
export function isDraftSavedAs({
  draft,
  monitor,
}: {
  draft: EvaluationBacktestDefinition["draft"];
  monitor: MonitorWithEvaluator;
}): boolean {
  return (
    // A save trims the statement the draft was sent with.
    draft.query.trim() === monitor.query?.trim() &&
    levelOf(draft.level) === levelOf(monitor.level) &&
    judgesAlike({ draft, monitor })
  );
}

/** The budget that ended a run, and when it resets. */
export const evaluationBacktestSpentBudgetSchema = z.object({
  name: z.string(),
  resumesAt: z.string().nullable(),
});
export type EvaluationBacktestSpentBudget = z.infer<typeof evaluationBacktestSpentBudgetSchema>;
