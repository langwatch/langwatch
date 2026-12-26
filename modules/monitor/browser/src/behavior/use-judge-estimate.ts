/**
 * The estimate for a judge being written, and why no price shows where the project cannot run its
 * model. The online evaluation editor and the evaluator page read their prices from it (ADR-243).
 */
import {
  deriveEstimateEngine,
  type JudgeDraft,
  judgeRunOf,
} from "../model/online-evaluation-judge.ts";
import { pricePerThousand } from "../model/online-evaluation-price.ts";
import { type DecisionModels, useDecisionModels } from "./use-decision-models.ts";
import { useModelCallable } from "./use-model-callable.ts";
import {
  type CostEstimate,
  useOnlineEvaluationEstimate,
} from "./use-online-evaluation-estimate.ts";

export function useJudgeEstimate({
  judge,
  ...counted
}: Omit<Parameters<typeof useOnlineEvaluationEstimate>[0], "engine"> & {
  judge: JudgeDraft;
}): CostEstimate {
  const { projectId } = counted;
  const running = judgeRunOf(judge);
  const decisionModels = useDecisionModels({
    projectId,
    enabled: running.engine === "decision",
  });
  const isModelCallable = useModelCallable({
    projectId,
    model: running.llmModel,
    enabled: running.engine === "llm_judge",
  });
  const estimate = useOnlineEvaluationEstimate({ ...counted, engine: deriveEstimateEngine(judge) });
  if (estimate.status !== "estimated") return estimate;
  // The server read the picked own model, which is missing from the list once its provider is off.
  if (estimate.estimate.pricing.detail === "own_unavailable") return estimate;
  const withheld = withheldOf({ judge: running, decisionModels, isModelCallable });
  return withheld ? { ...estimate, withheld } : estimate;
}

/** What the picked model costs per 1,000 calls, once this engine is priced. */
export function modelPriceOf({
  estimate,
  engine,
}: {
  estimate: CostEstimate;
  engine: JudgeDraft["engine"];
}): string | undefined {
  if (estimate.status !== "estimated" || estimate.withheld) return undefined;
  if (estimate.engine !== engine || engine === "code") return undefined;
  return pricePerThousand(
    estimate.estimate.costPerCallUsd,
    engine === "decision" ? "decisions" : "calls",
  );
}

/** Why no cost is shown for the draft's model: none to run on, none chosen, or none callable. */
function withheldOf({
  judge,
  decisionModels,
  isModelCallable,
}: {
  judge: JudgeDraft;
  decisionModels: DecisionModels;
  isModelCallable: boolean;
}): Extract<CostEstimate, { status: "estimated" }>["withheld"] {
  if (judge.engine === "llm_judge") return isModelCallable ? undefined : "model_not_callable";
  if (judge.engine !== "decision") return undefined;
  const isPicked = judge.decisionModel !== "";
  if (decisionModels.status === "ready" && decisionModels.models.length === 0) {
    // A picked model may be the hosted one, which this member is not shown.
    if (!isPicked || !decisionModels.isHostedUnread) return "no_decision_model";
  }
  return isPicked ? undefined : "no_model_picked";
}
