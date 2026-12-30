import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { getEvaluatorDefaultSettings } from "@langwatch/evaluator-contract";
import { useEffect, useEffectEvent } from "react";
import type { UseFormReturn } from "react-hook-form";

import { useAvailableEvaluators } from "../../../behavior/use-available-evaluators.ts";
import { useEvaluatorDefaultModels } from "../../../behavior/use-evaluator-default-models.ts";
import { useNewJudgeFallbackModel } from "../../../behavior/use-new-judge-fallback-model.ts";
import { DEFAULT_EMBEDDINGS_MODEL } from "../../../model/workflow/platform-defaults.ts";

type SettingsForm = UseFormReturn<{ settings: Record<string, unknown> }>;

function applyDefaults({
  form,
  defaults,
  prefix,
}: {
  form: SettingsForm;
  defaults: object;
  prefix: string;
}) {
  for (const [key, value] of Object.entries(defaults)) {
    if (typeof value === "object" && !Array.isArray(value) && value !== null) {
      applyDefaults({ form, defaults: value, prefix: `${prefix}.${key}` });
      continue;
    }
    // @ts-expect-error: runtime-built path not a literal form field
    form.setValue(`${prefix}.${key}`, value);
  }
}

/** Fills the evaluator's defaults, preferring the project's configured models once they resolve. */
export function useEvaluatorDefaultSettings({
  form,
  evaluatorType,
  enabled,
}: {
  form: SettingsForm;
  evaluatorType: string;
  enabled: boolean;
}): { isLoading: boolean } {
  const { project } = useOrganizationTeamProject();
  const { resolvedDefaultModel, resolvedDefaultEmbeddings } = useEvaluatorDefaultModels({
    projectId: project?.id,
  });
  const availableEvaluators = useAvailableEvaluators();
  const { fallbackModel, isLoading: isFallbackLoading } = useNewJudgeFallbackModel({
    evaluatorType,
    enabled,
  });

  const fillDefaults = useEffectEvent(() => {
    if (!enabled || isFallbackLoading) return;
    if (!availableEvaluators || !(evaluatorType in availableEvaluators)) return;
    applyDefaults({
      form,
      defaults: getEvaluatorDefaultSettings(
        availableEvaluators[evaluatorType],
        {
          defaultModel: resolvedDefaultModel.data?.model ?? null,
          embeddingsModel: resolvedDefaultEmbeddings.data?.model ?? null,
        },
        { defaultModel: fallbackModel, embeddingsModel: DEFAULT_EMBEDDINGS_MODEL },
      ),
      prefix: "settings",
    });
  });

  useEffect(() => {
    fillDefaults();
  }, [
    evaluatorType,
    resolvedDefaultModel.data?.model,
    resolvedDefaultEmbeddings.data?.model,
    fallbackModel,
    isFallbackLoading,
  ]);
  return { isLoading: enabled && isFallbackLoading };
}
