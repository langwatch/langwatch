import type { EvaluationCost, EvaluationResultColumns } from "@langwatch/evaluation-contract";
import {
  isCodeEvaluatorCheckType,
  isLlmJudgeEvaluator,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";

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

/** The resolved version's engine; a workflow is the customer's own and records none. */
function engineColumnOf(engine: EvaluatorEngine): Pick<EvaluationResultColumns, "engine"> {
  if (engine.kind === "code" && engine.source === "workflow") return { engine: null };
  return { engine: engine.kind };
}

/** A run's cost in US dollars; a cost in another currency records none. */
function costUsdColumn(cost: EvaluationCost | undefined): Pick<EvaluationResultColumns, "costUsd"> {
  if (!cost || cost.currency.toUpperCase() !== "USD") return { costUsd: null };
  return { costUsd: Number.isFinite(cost.amount) && cost.amount >= 0 ? cost.amount : null };
}

/**
 * The result columns an online run records. Every judge reads text today, so a run that was
 * judged is judged on text; a run that never reached its evaluator, or whose result is a column
 * of its query (ADR-247), records no `judgedOn`.
 */
export function onlineEvaluationResultColumns({
  evaluatorType,
  engine,
  threadId,
  judged,
  cost,
  reason,
}: {
  evaluatorType: string;
  engine?: EvaluatorEngine | null | undefined;
  threadId: string | undefined;
  judged: boolean;
  cost?: EvaluationCost | undefined;
  /** Present only on a failed run whose judge picked a reason code (ADR-240). */
  reason?: string | undefined;
}): EvaluationResultColumns {
  return {
    origin: "online",
    ...(engine ? engineColumnOf(engine) : engineColumn(evaluatorType)),
    judgedOn: judged && engine?.kind !== "query" ? "text" : null,
    reason: reason || null,
    conversationId: threadId || null,
    ...costUsdColumn(cost),
  };
}
