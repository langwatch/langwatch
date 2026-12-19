/** Where the details page's Edit button goes for one online evaluation. */

import { isLegacyOnlineEvaluationWorkbenchState } from "@langwatch/experiment-contract";

import { monitorApi } from "./monitor-api.ts";

/** Where an evaluation is edited: the editor page, its legacy workbench, or not known yet. */
export type EditTarget =
  | { kind: "editor" }
  | { kind: "workbench"; slug: string }
  | { kind: "pending" }
  | { kind: "failed"; error: unknown; retry: () => void }
  | { kind: "no_access" };

/**
 * A legacy experiment-backed evaluation is edited in its workbench. Edit waits for the lookup and
 * stays off when it failed; without experiment access it cannot be edited here at all.
 */
export function useEditTarget({
  projectId,
  experimentId,
  canViewExperiments,
}: {
  projectId: string | undefined;
  experimentId: string | null | undefined;
  canViewExperiments: boolean;
}): EditTarget {
  const lookup = !!projectId && !!experimentId && canViewExperiments;
  const experiments = monitorApi.experiments.getAllByProjectId.useQuery(
    { projectId: projectId ?? "" },
    { enabled: lookup },
  );
  if (projectId && experimentId && !canViewExperiments) return { kind: "no_access" };
  if (!lookup) return { kind: "editor" };
  if (experiments.data === undefined) {
    return experiments.isError
      ? { kind: "failed", error: experiments.error, retry: () => void experiments.refetch() }
      : { kind: "pending" };
  }
  const experiment = experiments.data.find((one) => one.id === experimentId);
  return experiment && isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState)
    ? { kind: "workbench", slug: experiment.slug }
    : { kind: "editor" };
}
