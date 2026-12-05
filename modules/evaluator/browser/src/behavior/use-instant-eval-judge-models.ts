/**
 * The built-in judge models: LangWatch's hosted models when the server releases them (LangWatch
 * Evals (preview) first where the router flag is on), then own decision models, only for the
 * evaluators Instant Evals answers (ADR-182, ADR-190).
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags } from "@langwatch/feature-flag-contract";
import { isInstantEvalJudgeEvaluatorType } from "@langwatch/instant-eval-judge-contract";
import {
  findDecisionModel,
  isLangWatchDecisionModelId,
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_EVALS_MODEL_ID,
  type BuiltInModel,
} from "@langwatch/model-provider-contract";

import { evaluatorApi } from "./evaluator-api.ts";

/** LangWatch's hosted decision model alone, never routed. */
const INSTANT_PREVIEW_BUILT_IN_MODEL: BuiltInModel = {
  value: LANGWATCH_DECISION_MODEL_ID,
  label: "LangWatch Instant (preview)",
};

/** The judge router (ADR-190), offered only where its flag is on. */
const EVALS_PREVIEW_BUILT_IN_MODEL: BuiltInModel = {
  value: LANGWATCH_EVALS_MODEL_ID,
  label: "LangWatch Evals (preview)",
  description: findDecisionModel(LANGWATCH_EVALS_MODEL_ID)?.description,
};

const NONE: readonly BuiltInModel[] = [];

export function useInstantEvalJudgeModels({
  projectId,
  organizationId,
  evaluatorType,
}: {
  projectId: string | undefined;
  organizationId: string | undefined;
  evaluatorType: string | undefined;
}): {
  builtInModels: readonly BuiltInModel[];
  isJudgeRouted: boolean;
  isLoading: boolean;
} {
  const isAnswered = !!projectId && isInstantEvalJudgeEvaluatorType(evaluatorType);
  const access = evaluatorApi.instantEval.access.useQuery(
    { projectId: projectId ?? "" },
    { enabled: isAnswered, staleTime: 5 * 60 * 1000 },
  );
  // Own models answer to their own flag on the server, never to the Instant Evals release.
  const decisionModels = evaluatorApi.modelProvider.listDecisionModelsForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled: isAnswered },
  );
  const router = useFeatureFlag(FrontendFlags.release_instant_evals_judge_router, {
    projectId,
    organizationId,
    enabled: isAnswered && !!organizationId,
  });
  if (!isAnswered) {
    return { builtInModels: NONE, isJudgeRouted: false, isLoading: false };
  }
  const isJudgeRouted = router.enabled;
  // LangWatch's models keep their names and places first; the server's hosted entries are twins.
  const own = (decisionModels.data ?? []).filter(
    (model) => !isLangWatchDecisionModelId(model.value),
  );
  const offered = isJudgeRouted
    ? [EVALS_PREVIEW_BUILT_IN_MODEL, INSTANT_PREVIEW_BUILT_IN_MODEL]
    : [INSTANT_PREVIEW_BUILT_IN_MODEL];
  const hosted = access.data?.hostedReleased ? offered : NONE;

  return {
    builtInModels: own.length === 0 ? hosted : [...hosted, ...own],
    isJudgeRouted,
    isLoading: access.isLoading || decisionModels.isLoading || router.isLoading,
  };
}
