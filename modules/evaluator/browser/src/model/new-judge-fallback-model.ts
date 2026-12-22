/**
 * The model a new judge falls back to when the project resolves none: LangWatch Evals (preview)
 * for a new project (no enabled provider) where it is released, else the provider default.
 * @see modules/evaluator/specs/new-judge-default-model.feature
 */
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  isInstantEvalJudgeEvaluatorType,
} from "@langwatch/instant-eval-judge-contract";
import { DEFAULT_MODEL, isDispatchableProvider } from "@langwatch/model-provider-contract";

export function newJudgeFallbackModel({
  evaluatorType,
  isHostedReleased,
  isJudgeRouted,
  hasEnabledProvider,
}: {
  evaluatorType: string | undefined;
  isHostedReleased: boolean;
  isJudgeRouted: boolean;
  hasEnabledProvider: boolean;
}): string {
  const offersEvals = isHostedReleased && isJudgeRouted;
  return offersEvals && !hasEnabledProvider && isInstantEvalJudgeEvaluatorType(evaluatorType)
    ? INSTANT_EVAL_JUDGE_MODEL_ID
    : DEFAULT_MODEL;
}

/** Whether the project runs models on a provider of its own; an unread list counts as yes. */
export function hasOwnModelProvider({
  providers,
  isUnread,
}: {
  providers:
    | readonly { provider: string; enabled: boolean; disabledAt: string | null }[]
    | undefined;
  isUnread: boolean;
}): boolean {
  if (isUnread || !providers) return true;
  return providers.some(
    (entry) => entry.enabled && !entry.disabledAt && isDispatchableProvider(entry.provider),
  );
}
