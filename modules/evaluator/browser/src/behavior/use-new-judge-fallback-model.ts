/**
 * The model a new judge falls back to for this project: LangWatch Evals (preview) for a new
 * project where it is released, else the provider default (newJudgeFallbackModel).
 */
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";

import { newJudgeFallbackModel } from "../model/new-judge-fallback-model.ts";
import { evaluatorApi } from "./evaluator-api.ts";
import { useInstantEvalJudgeModels } from "./use-instant-eval-judge-models.ts";

export function useNewJudgeFallbackModel({
  evaluatorType,
  enabled = true,
}: {
  evaluatorType: string | undefined;
  enabled?: boolean;
}): { fallbackModel: string; isLoading: boolean } {
  const { project, organization } = useOrganizationTeamProject();
  const judgeModels = useInstantEvalJudgeModels({
    projectId: enabled ? project?.id : undefined,
    organizationId: organization?.id,
    evaluatorType,
  });
  const providers = evaluatorApi.modelProvider.listAllForProjectForFrontend.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: enabled && !!project?.id },
  );
  const fallbackModel = newJudgeFallbackModel({
    evaluatorType,
    isHostedReleased: judgeModels.builtInModels.some(
      (model) => model.value === INSTANT_EVAL_JUDGE_MODEL_ID,
    ),
    isJudgeRouted: judgeModels.isJudgeRouted,
    hasEnabledProvider: (providers.data ?? []).some((provider) => provider.enabled),
  });
  return { fallbackModel, isLoading: judgeModels.isLoading || providers.isLoading };
}
