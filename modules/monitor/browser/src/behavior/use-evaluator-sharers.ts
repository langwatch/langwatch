/**
 * The project's other online evaluations that run an evaluator, by name, so an edit can say what
 * else it changes.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { monitorApi } from "./monitor-api.ts";

export function useEvaluatorSharers({
  projectId,
  monitorId,
  evaluatorId,
}: {
  projectId: string;
  monitorId: string | undefined;
  /** Undefined asks nothing: no evaluator is about to change. */
  evaluatorId: string | undefined;
}): readonly string[] {
  const monitors = monitorApi.monitors.getAllForProject.useQuery(
    { projectId },
    { enabled: evaluatorId !== undefined },
  );
  if (evaluatorId === undefined) return [];
  return (monitors.data ?? [])
    .filter((monitor) => monitor.evaluatorId === evaluatorId && monitor.id !== monitorId)
    .map((monitor) => monitor.name);
}
