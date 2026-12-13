/**
 * The decision models How to judge offers: LangWatch's hosted one when it is released, then the
 * project's own. Asked only once the Decision model engine is picked.
 */
import {
  isLangWatchDecisionModelId,
  LANGWATCH_WRITTEN_MODEL_ID,
} from "@langwatch/model-provider-contract";

import { monitorApi } from "./monitor-api.ts";

/** LangWatch's hosted decision model, as a saved judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_WRITTEN_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

export type DecisionModelOption = Readonly<{ value: string; label: string }>;

export type DecisionModels =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "failed"; retry: () => void }>
  | Readonly<{ status: "ready"; models: readonly DecisionModelOption[] }>;

export function useDecisionModels({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): DecisionModels {
  const access = monitorApi.instantEval.access.useQuery({ projectId }, { enabled });
  const own = monitorApi.modelProvider.listDecisionModelsForProject.useQuery(
    { projectId },
    { enabled },
  );
  // A failed refetch keeps the options already loaded; only a first load that failed asks to retry.
  if ((access.isError && !access.data) || (own.isError && !own.data)) {
    return {
      status: "failed",
      retry: () => {
        void access.refetch();
        void own.refetch();
      },
    };
  }
  if (!access.data || !own.data) return { status: "loading" };
  const hosted = access.data.hostedReleased ? [HOSTED_DECISION_MODEL] : [];
  const others = own.data.filter((model) => !isLangWatchDecisionModelId(model.value));
  return { status: "ready", models: [...hosted, ...others] };
}
