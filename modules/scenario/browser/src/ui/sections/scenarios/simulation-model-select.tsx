import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { Text, VStack } from "@langwatch/design-system/primitives";
import {
  INHERIT_SENTINEL,
  ProviderModelSelector,
} from "@langwatch/design-system/provider-model-selector";
import { useFeatureFlag } from "@langwatch/feature-flag-client";
import { FrontendFlags, NOT_TARGETED } from "@langwatch/feature-flag-contract";
import {
  buildCustomModelDisplayNames,
  judgePickerOptions,
  isLangWatchJudgeModelId,
  LANGWATCH_JUDGE_MODEL_ID,
  langwatchJudgePickerOption,
  LATEST_ALIAS_PROVIDERS,
  modelPickerOption,
  modelSelectorOptions,
  savedModelLabel,
} from "@langwatch/model-provider-contract";
import { useMemo } from "react";

import {
  useProjectModelProviders,
  useResolvedDefaultModel,
} from "../../../behavior/scenarios/use-scenario-models.ts";

/**
 * Model picker for the scenario user-simulator and judge roles.
 */
export function SimulationModelSelect({
  label,
  value,
  onChange,
  featureKey,
  size = "full",
}: {
  /** Left out where the caller writes its own label above the picker. */
  label?: string;
  value: string | null;
  onChange: (value: string | null) => void;
  featureKey: "scenarios.user_simulator" | "scenarios.judge";
  size?: "sm" | "md" | "full";
}) {
  const { project, organization } = useOrganizationTeamProject();
  const projectId = project?.id ?? "";
  // LangWatch's own scenario judge, listed for the judge only and only where its flag is on.
  // Asked of the organization only, as Default models and every server check ask it.
  const judgePreview = useFeatureFlag(FrontendFlags.release_langwatch_judge_preview, {
    projectId: NOT_TARGETED,
    organizationId: organization?.id ?? NOT_TARGETED,
    enabled: featureKey === "scenarios.judge" && !!organization?.id,
  });
  const isJudgePreviewOffered = featureKey === "scenarios.judge" && judgePreview.enabled;

  const projectProviders = useProjectModelProviders({ projectId });

  const resolvedDefault = useResolvedDefaultModel({ projectId, featureKey });

  // Chat models the project can actually use: aliases + registry + custom
  // entries from enabled providers. Same source the default-models drawer
  // narrows from, so the two pickers never disagree about what's available.
  const options = useMemo(() => {
    const providers = projectProviders.data ?? [];
    const enabled = providers.filter((p) => p.enabled === true);
    const enabledKeys = new Set(enabled.map((p) => p.provider));

    const aliases: string[] = [];
    for (const provider of LATEST_ALIAS_PROVIDERS) {
      if (!enabledKeys.has(provider)) continue;
      aliases.push(`${provider}/latest`, `${provider}/latest-mini`);
    }

    const registry = modelSelectorOptions
      .filter((o) => o.mode === "chat" && enabledKeys.has(o.value.split("/")[0] ?? ""))
      .map((o) => o.value);

    const custom: string[] = [];
    for (const p of enabled) {
      for (const m of p.customModels ?? []) {
        if (m?.modelId) custom.push(`${p.provider}/${m.modelId}`);
      }
    }

    return Array.from(new Set([...aliases, ...custom, ...registry]));
  }, [projectProviders.data]);

  // Configured custom-model display names, keyed by `<provider>/<modelId>`.
  const displayNames = useMemo(
    () => ({
      ...buildCustomModelDisplayNames(projectProviders.data ?? []),
      [LANGWATCH_JUDGE_MODEL_ID]: langwatchJudgePickerOption().label,
    }),
    [projectProviders.data],
  );

  const query = useMemo(
    () => ({
      data: judgePickerOptions({
        llmOptions: options.map((modelValue) => modelPickerOption({ displayNames, modelValue })),
        isJudgePreviewOffered,
      }),
      isLoading: projectProviders.isLoading,
    }),
    [options, displayNames, projectProviders.isLoading, isJudgePreviewOffered],
  );

  const inheritModel = resolvedDefault.data?.model ?? "";
  // A judge saved on LangWatch Judge (preview) keeps its name in the trigger after the flag turns
  // off, though no row is checked, so say that it is gone.
  const isSavedJudgeGone =
    featureKey === "scenarios.judge" &&
    !isJudgePreviewOffered &&
    !judgePreview.isLoading &&
    !!organization?.id &&
    !!value &&
    isLangWatchJudgeModelId(value);

  return (
    <VStack align="stretch" gap={1} width="full">
      {label && (
        <Text fontSize="sm" fontWeight="medium">
          {label}
        </Text>
      )}
      <ProviderModelSelector
        model={value ?? ""}
        query={query}
        labelFor={(fullModelId) => savedModelLabel({ fullModelId, displayNames, offered: options })}
        size={size}
        onChange={(model) => onChange(model === INHERIT_SENTINEL ? null : model)}
        inheritOption={inheritModel ? { model: inheritModel, label: "Default model" } : undefined}
      />
      {isSavedJudgeGone && (
        <Text fontSize="xs" color="fg.muted" data-testid="simulation-model-unavailable">
          {langwatchJudgePickerOption().label} is no longer offered here. Pick another model.
        </Text>
      )}
    </VStack>
  );
}
