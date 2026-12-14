/**
 * The project's online evaluations a query can run after, read where the project runs the
 * micro-batch, since only the micro-batch runs them (ADR-249).
 */
import { createContext, useContext } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import {
  NO_UPSTREAM_EVALUATIONS,
  upstreamEvaluationsOf,
  type UpstreamEvaluations,
} from "../model/online-evaluation-upstream.ts";
import { monitorApi } from "./monitor-api.ts";

const UpstreamEvaluationsContext = createContext<UpstreamEvaluations>(NO_UPSTREAM_EVALUATIONS);

/** Hands the editor's choices to the condition form, the sentence and the variable rows. */
export const UpstreamEvaluationsProvider = UpstreamEvaluationsContext.Provider;

export function useUpstreamEvaluations(): UpstreamEvaluations {
  return useContext(UpstreamEvaluationsContext);
}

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
  const choices = upstreamEvaluationsOf({ monitors: monitors.data ?? [], monitorId });
  // A failed refetch keeps the choices already loaded; only a first read that failed asks to retry.
  if (!monitors.isError || monitors.data) return choices;
  return { ...choices, loadFailure: { retry: () => void monitors.refetch() } };
}
