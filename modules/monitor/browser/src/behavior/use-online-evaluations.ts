import { isLegacyOnlineEvaluationWorkbenchState } from "@langwatch/experiment-contract";

import { monitorApi } from "./monitor-api.ts";

/** The project's online evaluations and the legacy workbenches. */
export function useOnlineEvaluations({
  projectId,
  canManage,
  canViewExperiments,
}: {
  projectId: string | undefined;
  canManage: boolean;
  canViewExperiments: boolean;
}) {
  const monitors = monitorApi.monitors.getAllForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId },
  );

  const experiments = monitorApi.experiments.getAllByProjectId.useQuery(
    { projectId: projectId ?? "" },
    {
      enabled: !!projectId && canManage && canViewExperiments && monitors.isSuccess,
    },
  );

  const experimentSlugs = new Map(
    (experiments.data ?? [])
      .filter((experiment) => isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState))
      .map((experiment) => [experiment.id, experiment.slug] as const),
  );

  const monitorById = new Map(
    (monitors.data ?? []).map((monitor) => [monitor.id, monitor] as const),
  );

  return { monitors, monitorById, experimentSlugs };
}
