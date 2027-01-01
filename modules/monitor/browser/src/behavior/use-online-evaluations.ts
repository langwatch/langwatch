import { isLegacyOnlineEvaluationWorkbenchState } from "@langwatch/experiment-contract";

import { piiStatusOf } from "../model/pii-price-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { useMissingKeyWords } from "./use-missing-key-words.ts";
import { useModelNotices } from "./use-model-notices.ts";
import { usePiiStatusTerms } from "./use-pii-check-terms.ts";

/** The project's online evaluations, their seven-day performance and the legacy workbenches. */
export function useOnlineEvaluations({
  projectId,
  timeZone,
  canManage,
  canViewAnalytics,
  canViewExperiments,
}: {
  projectId: string | undefined;
  timeZone: string;
  canManage: boolean;
  canViewAnalytics: boolean;
  canViewExperiments: boolean;
}) {
  const monitors = monitorApi.monitors.getAllForProject.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId },
  );

  const terms = usePiiStatusTerms({ projectId, monitors: monitors.data });

  const performance = monitorApi.evaluations.getMonitorPerformanceForProject.useQuery(
    { projectId: projectId ?? "", timeZone: timeZone },
    {
      enabled: !!projectId && canViewAnalytics && monitors.isSuccess,
    },
  );

  const experiments = monitorApi.experiments.getAllByProjectId.useQuery(
    { projectId: projectId ?? "" },
    {
      enabled: !!projectId && canManage && canViewExperiments && monitors.isSuccess,
    },
  );

  const modelNotices = useModelNotices({ projectId, monitors: monitors.data });
  const missingKeys = useMissingKeyWords({ projectId, monitors: monitors.data });

  const performanceByMonitor = new Map(
    performance.data?.map((item) => [item.monitorId, item] as const) ?? [],
  );

  const experimentSlugs = new Map(
    (experiments.data ?? [])
      .filter((experiment) => isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState))
      .map((experiment) => [experiment.id, experiment.slug] as const),
  );

  const monitorById = new Map(
    (monitors.data ?? []).map((monitor) => [monitor.id, monitor] as const),
  );

  const rows =
    monitors.data?.map((monitor) => ({
      id: monitor.id,
      name: monitor.name,
      checkType: monitor.checkType,
      enabled: monitor.enabled,
      autoPausedReason: monitor.enabled ? null : (monitor.autoPausedReason ?? null),
      autoPausedCause: monitor.enabled ? null : (monitor.autoPausedCause ?? null),
      executionMode: monitor.executionMode,
      piiStatus: piiStatusOf({ ...monitor, terms }),
      createdByName: monitor.createdBy?.name ?? null,
      modelNotice: modelNotices.get(monitor.id),
      missingKey: missingKeys.get(monitor.id),
      performance: performanceByMonitor.get(monitor.id),
      hasPerformanceError: performance.isError,
    })) ?? [];

  return { monitors, performance, rows, monitorById, experimentSlugs };
}
