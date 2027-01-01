import type {
  EvaluationCost,
  EvaluationJudgedOn,
  EvaluationResultColumns,
} from "@langwatch/evaluation-contract";
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  isCodeEvaluatorCheckType,
  isLlmJudgeEvaluator,
  type EvaluatorEngine,
} from "@langwatch/evaluator-contract";

import type { JudgeTokens } from "./evaluation-judge-tokens.rules.ts";

/**
 * The engine an evaluator type runs on. Workflow and SDK-reported (`custom/`) evaluators record
 * no engine: what they do is the customer's own.
 */
export function engineColumn(evaluatorType: string): Pick<EvaluationResultColumns, "engine"> {
  if (evaluatorType === "workflow" || evaluatorType.startsWith("custom/")) return { engine: null };
  if (isLlmJudgeEvaluator(evaluatorType)) return { engine: "llm_judge" };
  if (evaluatorType === AGENT_JUDGE_EVALUATOR_TYPE) return { engine: "agent" };
  if (isCodeEvaluatorCheckType(evaluatorType)) return { engine: "code" };
  return { engine: "specialised" };
}

/** The resolved version's engine; a workflow is the customer's own and records none. */
function engineColumnOf(engine: EvaluatorEngine): Pick<EvaluationResultColumns, "engine"> {
  if (engine.kind === "code" && engine.source === "workflow") return { engine: null };
  return { engine: engine.kind };
}

/** A run's cost in US dollars; a cost in another currency records none. */
export function costUsdColumn(
  cost: EvaluationCost | undefined,
): Pick<EvaluationResultColumns, "costUsd"> {
  if (!cost || cost.currency.toUpperCase() !== "USD") return { costUsd: null };
  return { costUsd: Number.isFinite(cost.amount) && cost.amount >= 0 ? cost.amount : null };
}

/** A judge call's input tokens; a run whose judge reported none records none. */
function judgeTokenColumns(
  judgeTokens: JudgeTokens | undefined,
): Pick<EvaluationResultColumns, "judgeInputTokens" | "judgeCacheReadTokens"> {
  if (!judgeTokens) return { judgeInputTokens: null, judgeCacheReadTokens: null };
  return { judgeInputTokens: judgeTokens.input, judgeCacheReadTokens: judgeTokens.cacheRead };
}

/**
 * The result columns an online run records. A judged run was judged on text unless its judge says
 * it read an image or audio; a run that never reached its evaluator, or whose result is a column
 * of its query (ADR-247), records no `judgedOn`.
 */
export function onlineEvaluationResultColumns({
  evaluatorType,
  engine,
  threadId,
  judged,
  isBackfill = false,
  cost,
  reason,
  judgeTokens,
  judgedOn = "text",
}: {
  evaluatorType: string;
  engine?: EvaluatorEngine | null | undefined;
  threadId: string | undefined;
  judged: boolean;
  /** Sent by a backfill over stored traces (ADR-277). */
  isBackfill?: boolean;
  cost?: EvaluationCost | undefined;
  /** Present only on a failed run whose judge picked a reason code (ADR-240). */
  reason?: string | undefined;
  /** The input tokens an LLM judge call sent and the ones its prompt cache served (ADR-249). */
  judgeTokens?: JudgeTokens | undefined;
  /** What the judge read beside text. */
  judgedOn?: EvaluationJudgedOn | undefined;
}): EvaluationResultColumns {
  return {
    origin: isBackfill ? "backfill" : "online",
    ...(engine ? engineColumnOf(engine) : engineColumn(evaluatorType)),
    judgedOn: judged && engine?.kind !== "query" ? judgedOn : null,
    reason: reason || null,
    conversationId: threadId || null,
    ...costUsdColumn(cost),
    ...judgeTokenColumns(judgeTokens),
  };
}
