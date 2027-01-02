/**
 * The estimate for a judge being written, and why no price shows where the project cannot run its
 * model. The online evaluation editor and the evaluator page read their prices from it (ADR-243).
 */
import {
  deriveEstimateEngine,
  isOwnModelJudge,
  type JudgeDraft,
  judgeRunOf,
} from "@langwatch/monitor-contract/draft";

import { pricePerThousand } from "../model/online-evaluation-price.ts";
import { monitorApi } from "./monitor-api.ts";
import { type DecisionModels, useDecisionModels } from "./use-decision-models.ts";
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
    // LangWatch's own model needs no provider of the project's.
    enabled: running.engine === "llm_judge" && !isOwnModelJudge(running),
  });
  const counts = useOnlineEvaluationEstimate({ ...counted, engine: deriveEstimateEngine(judge) });
  if (counts.status !== "estimated") return counts;
  // Priced as the decision model that answers it, and still the LLM judge picked here.
  const estimate = isOwnModelJudge(running) ? { ...counts, engine: "llm_judge" as const } : counts;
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

/**
 * Whether the project can call the LLM judge's model: the provider in front of its id is enabled.
 * While the providers load, or if they cannot be read, the model is taken as callable, so a slow
 * read never hides a price that is real.
 */
function useModelCallable({
  projectId,
  model,
  enabled,
}: {
  projectId: string;
  model: string;
  enabled: boolean;
}): boolean {
  const providers = monitorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId },
    { enabled },
  );
  if (!enabled || providers.isError || !providers.data) return true;
  const provider = model.split("/")[0] ?? "";
  return providers.data.some((row) => row.provider === provider && row.enabled);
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
  // Until the models are read, the judge is priced as LangWatch's own, which it starts on.
  if (!isPicked && decisionModels.status === "loading") return undefined;
  if (decisionModels.status === "ready" && decisionModels.models.length === 0) {
    // A picked model may be the hosted one, which this member is not shown.
    if (!isPicked || !decisionModels.isHostedUnread) return "no_decision_model";
  }
  return isPicked ? undefined : "no_model_picked";
}
