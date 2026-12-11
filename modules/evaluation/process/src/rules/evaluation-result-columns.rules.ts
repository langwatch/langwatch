import type { EvaluationCost, EvaluationResultColumns } from "@langwatch/evaluation-contract";
import { isCodeEvaluatorCheckType, isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";

/**
 * The engine an evaluator type runs on. Workflow and SDK-reported (`custom/`) evaluators record
 * no engine: what they do is the customer's own.
 */
function engineColumn(evaluatorType: string): Pick<EvaluationResultColumns, "engine"> {
  if (evaluatorType === "workflow" || evaluatorType.startsWith("custom/")) return { engine: null };
  if (isLlmJudgeEvaluator(evaluatorType)) return { engine: "llm_judge" };
  if (isCodeEvaluatorCheckType(evaluatorType)) return { engine: "code" };
  return { engine: "specialised" };
}

/** A run's cost in US dollars; a cost in another currency records none. */
function costUsdColumn(cost: EvaluationCost | undefined): Pick<EvaluationResultColumns, "costUsd"> {
  if (!cost || cost.currency.toUpperCase() !== "USD") return { costUsd: null };
  return { costUsd: Number.isFinite(cost.amount) && cost.amount >= 0 ? cost.amount : null };
}

/**
 * The result columns an online run records. Every judge reads text today, so a run that was
 * judged is judged on text; a run that never reached its evaluator records no `judgedOn`.
 */
export function onlineEvaluationResultColumns({
  evaluatorType,
  threadId,
  judged,
  cost,
}: {
  evaluatorType: string;
  threadId: string | undefined;
  judged: boolean;
  cost?: EvaluationCost | undefined;
}): EvaluationResultColumns {
  return {
    origin: "online",
    ...engineColumn(evaluatorType),
    judgedOn: judged ? "text" : null,
    reason: null,
    conversationId: threadId || null,
    ...costUsdColumn(cost),
  };
}
