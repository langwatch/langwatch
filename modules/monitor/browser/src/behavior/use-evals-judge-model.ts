/**
 * Whether an LLM judge may pick LangWatch Evals (preview), LangWatch's own judge: where the hosted
 * models are released and the judge router answers for this organization.
 */
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export function useEvalsJudgeModel({
  projectId,
  enabled,
}: {
  projectId: string;
  enabled: boolean;
}): { isOffered: boolean; isLoading: boolean } {
  const host = useMonitorHost();
  const isRouted = host.isJudgeRouted();
  // The hosted models' release is read with `analytics:view`; without it none is offered.
  const canRead = enabled && isRouted !== false && host.hasPermission("analytics:view");
  const access = monitorApi.instantEval.access.useQuery({ projectId }, { enabled: canRead });
  if (!canRead) return { isOffered: false, isLoading: false };
  return {
    isOffered: isRouted === true && access.data?.hostedReleased === true,
    isLoading: isRouted === undefined || (!access.data && !access.isError),
  };
}
