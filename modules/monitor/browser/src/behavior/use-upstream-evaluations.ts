/**
 * The project's online evaluations a query can run after, read where the project runs the
 * micro-batch, since only the micro-batch runs them (ADR-249).
 */
import { useMonitorHost } from "../model/monitor-host.ts";
import {
  upstreamEvaluationsOf,
  type UpstreamEvaluations,
} from "../model/online-evaluation-upstream.ts";
import { monitorApi } from "./monitor-api.ts";

export function useUpstreamEvaluationChoices({
  projectId,
  monitorId,
}: {
  projectId: string;
  /** The evaluation being edited; absent for a new one. */
  monitorId: string | undefined;
}): UpstreamEvaluations {
  const isMicrobatchOn = useMonitorHost().isMicrobatchEnabled() === true;
  const monitors = monitorApi.monitors.getAllForProject.useQuery(
    { projectId },
    { enabled: isMicrobatchOn },
  );
  return upstreamEvaluationsOf({ monitors: monitors.data ?? [], monitorId });
}
