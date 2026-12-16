import { allModelOptions } from "@langwatch/model-provider-contract";
import { useEffect, useMemo, useState } from "react";

import { api } from "../../../../behavior/langy-api.ts";
import { useLangyStore } from "../../../../behavior/langy.store.ts";
import {
  resolveComposerModel,
  unservedDefaultModel,
} from "../../../composer/model/langy-composer-model.ts";
import type { LangyErrorPresentation } from "../logic/langy-error-explainer.ts";
import { useLangyModelOptions } from "./use-langy-model-options.ts";

/**
 * The same feature key Langy's chat route resolves against. Seeds the composer's picker with
 * whatever is actually resolving today.
 */
export const LANGY_GATE_FEATURE_KEY = "langy.chat";

const MODEL_QUERY_OPTIONS = { staleTime: 300_000, refetchOnWindowFocus: false } as const;

/**
 * The composer's model: what the gate resolves to, what the project may pick from, and what its
 * connected providers can actually serve. Seeds the picker, and snaps away from a model no
 * connected provider serves, so the composer never holds a model its own menu does not offer.
 */
export function useLangyComposerModel({ projectId }: { projectId: string | undefined }) {
  const modelOverride = useLangyStore((s) => s.modelOverride);
  const setModelOverride = useLangyStore((s) => s.setModelOverride);
  const seedFollowsDefault = useLangyStore(
    (s) => !s.isModelPickedByUser && s.modelSeededForConversationId === null,
  );

  const resolvedDefaultQuery = api.modelProvider.getResolvedDefault.useQuery(
    { projectId: projectId ?? "", featureKey: LANGY_GATE_FEATURE_KEY },
    { enabled: !!projectId, ...MODEL_QUERY_OPTIONS },
  );
  const resolvedDefaultModel = resolvedDefaultQuery.data?.model;

  const guided = useLangyStore((state) => !!state.pendingKickoff);

  // The project's Langy key may narrow the picker to an allowlist; null falls
  // back to every model the project's providers offer.
  const modelsAllowedQuery = api.langy.modelsAllowed.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId, ...MODEL_QUERY_OPTIONS },
  );
  const langyModelsAllowed = modelsAllowedQuery.data?.modelsAllowed ?? null;
  const modelOptions = useMemo(() => langyModelsAllowed ?? allModelOptions, [langyModelsAllowed]);

  // Narrowed to the providers connected at this project, team, or organization
  // (ADR-021), the same ladder the turn's virtual key walks.
  const { selectOptions, providers } = useLangyModelOptions({
    options: modelOptions,
    model: modelOverride,
    featureKey: LANGY_GATE_FEATURE_KEY,
  });
  const reachableModels = useMemo(
    () => selectOptions.map((option) => option.value),
    [selectOptions],
  );

  const langyDefaultModel = reachableModels.includes(resolvedDefaultModel ?? "")
    ? resolvedDefaultModel
    : null;

  const resolvedDefaultSettled = !resolvedDefaultQuery.isPending;
  // A role assignment can outlive its provider. Keep the kickoff queued while
  // the picker loads and while the inline setup reconnects the missing provider.
  const defaultProvider = resolvedDefaultModel?.split("/")[0];
  const missingProvider =
    guided &&
    providers.isSuccess &&
    reachableModels.length === 0 &&
    !providers.data.some((row) => row.enabled && row.provider === defaultProvider);
  const langyNeedsModel =
    !!projectId && resolvedDefaultQuery.isSuccess && (!resolvedDefaultModel || missingProvider);
  const settled =
    !resolvedDefaultQuery.isLoading &&
    !modelsAllowedQuery.isLoading &&
    (!guided || !providers.isLoading);

  useEffect(() => {
    const next = resolveComposerModel({
      current: modelOverride,
      resolvedDefault: resolvedDefaultModel,
      resolvedDefaultSettled,
      reachable: reachableModels,
      seedFollowsDefault,
    });
    if (next) setModelOverride(next);
  }, [
    resolvedDefaultModel,
    resolvedDefaultSettled,
    seedFollowsDefault,
    modelOverride,
    reachableModels,
    setModelOverride,
  ]);

  const unservedDefault = unservedDefaultModel({
    resolvedDefault: resolvedDefaultModel,
    settled: settled && !resolvedDefaultQuery.isPending,
    reachable: reachableModels,
  });
  const [dismissedUnserved, setDismissedUnserved] = useState<string | null>(null);

  return {
    modelOverride,
    modelOptions,
    reachableModels,
    langyDefaultModel,
    /** Names a resolved default no connected provider serves, instead of switching silently. */
    unservedDefaultNotice:
      unservedDefault && unservedDefault !== dismissedUnserved
        ? unservedDefaultPresentation({ defaultModel: unservedDefault, current: modelOverride })
        : null,
    dismissUnservedDefault: () => setDismissedUnserved(unservedDefault),
    langyNeedsModel,
    /** Both model reads have answered, so "no model" is a fact rather than a wait. */
    modelQueriesSettled: settled,
    resolvedDefault: resolvedDefaultQuery.data ?? null,
    refetchResolvedDefault: resolvedDefaultQuery.refetch,
    /** The model a panel-open warm boots the worker on, once both model reads settled. */
    warmModel: settled ? modelOverride || langyDefaultModel || null : null,
  };
}

/**
 * A conversation keeps the model it was last used with: when its history lands, the picker
 * follows its latest turn's model — unless the user already picked one, and never a model the
 * project can no longer serve.
 */
export function useFollowConversationModel({
  activeConversationId,
  conversationLastModel,
  reachableModels,
}: {
  activeConversationId: string | null;
  conversationLastModel: string | null | undefined;
  reachableModels: string[];
}) {
  useEffect(() => {
    if (!activeConversationId || !conversationLastModel) return;
    if (reachableModels.length > 0 && !reachableModels.includes(conversationLastModel)) return;
    useLangyStore.getState().followConversationModel({
      conversationId: activeConversationId,
      model: conversationLastModel,
    });
  }, [activeConversationId, conversationLastModel, reachableModels]);
}

function unservedDefaultPresentation({
  defaultModel,
  current,
}: {
  defaultModel: string;
  current: string;
}): LangyErrorPresentation {
  return {
    kind: "langy_default_model_unserved",
    title: `Langy's default model ${defaultModel} isn't available`,
    description: current
      ? `None of this project's model providers serves it right now, so this chat uses ${current}.`
      : "None of this project's model providers serves it right now.",
    render: "composer-notice",
  };
}
