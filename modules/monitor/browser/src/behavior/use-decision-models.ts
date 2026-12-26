/**
 * The decision models How to judge offers: LangWatch's hosted one when it is released, then the
 * project's own. Asked only once the Decision model engine is picked.
 */
import { isLangWatchDecisionModelId } from "@langwatch/model-provider-contract";

import { HOSTED_DECISION_MODEL, type DecisionModelOption } from "../model/decision-models.ts";
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export type DecisionModels =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "failed"; retry: () => void }>
  | Readonly<{
      status: "ready";
      models: readonly DecisionModelOption[];
      /** The member may not read whether the hosted model is on, so it is missing here if it is. */
      isHostedUnread: boolean;
    }>;

export function useDecisionModels({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): DecisionModels {
  // The hosted model's release is read with `analytics:view`; without it only the project's own.
  const canReadHosted = useMonitorHost().hasPermission("analytics:view");
  const access = monitorApi.instantEval.access.useQuery(
    { projectId },
    { enabled: enabled && canReadHosted },
  );
  const own = monitorApi.modelProvider.listDecisionModelsForProject.useQuery(
    { projectId },
    { enabled },
  );
  // A failed refetch keeps the options already loaded; only a first load that failed asks to retry.
  const accessFailed = canReadHosted && access.isError && !access.data;
  if (accessFailed || (own.isError && !own.data)) {
    return {
      status: "failed",
      retry: () => {
        // A refetch ignores `enabled`; the server refuses the hosted read without analytics:view.
        if (canReadHosted) void access.refetch();
        void own.refetch();
      },
    };
  }
  if ((canReadHosted && !access.data) || !own.data) return { status: "loading" };
  const hosted = canReadHosted && access.data?.hostedReleased ? [HOSTED_DECISION_MODEL] : [];
  const others = own.data.filter((model) => !isLangWatchDecisionModelId(model.value));
  return { status: "ready", models: [...hosted, ...others], isHostedUnread: !canReadHosted };
}
