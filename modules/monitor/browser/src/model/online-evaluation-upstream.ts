/**
 * The project's other online evaluations a query can run after, for the condition form and the
 * sentence: each one's name, and whether picking it would loop. ADR-249.
 */
import {
  MONITOR_UPSTREAM_VARIABLES,
  monitorDependencyGraphOf,
  runsAfterMonitor,
} from "@langwatch/monitor-contract";
import { createContext, useContext } from "react";

/** One evaluation the condition form offers; `wouldLoop` names why it cannot be picked. */
export type UpstreamChoice = Readonly<{ id: string; name: string; wouldLoop: boolean }>;

export type UpstreamEvaluations = Readonly<{
  choices: readonly UpstreamChoice[];
  nameOf: (id: string) => string | undefined;
}>;

const NONE: UpstreamEvaluations = { choices: [], nameOf: () => undefined };

/** The choices for the evaluation being edited, or a new one when `monitorId` is absent. */
export function upstreamEvaluationsOf({
  monitors,
  monitorId,
}: {
  monitors: readonly Readonly<{
    id: string;
    name: string;
    matchPlan?: Readonly<{ dependsOn: readonly string[] }> | null;
  }>[];
  monitorId: string | undefined;
}): UpstreamEvaluations {
  const graph = monitorDependencyGraphOf(monitors);
  const names = new Map(monitors.map((monitor) => [monitor.id, monitor.name] as const));
  const choices = monitors
    .filter((monitor) => monitor.id !== monitorId)
    .map((monitor) => ({
      id: monitor.id,
      name: monitor.name,
      wouldLoop:
        monitorId !== undefined && runsAfterMonitor({ graph, monitorId, upstreamId: monitor.id }),
    }));
  return { choices, nameOf: (id) => names.get(id) };
}

/** The variables a query that runs after another evaluation hands the judge. */
export function upstreamVariablesOf(upstreamIds: readonly string[]): readonly string[] {
  return upstreamIds.length > 0 ? MONITOR_UPSTREAM_VARIABLES : [];
}

const UpstreamEvaluationsContext = createContext<UpstreamEvaluations>(NONE);

export const UpstreamEvaluationsProvider = UpstreamEvaluationsContext.Provider;

export function useUpstreamEvaluations(): UpstreamEvaluations {
  return useContext(UpstreamEvaluationsContext);
}
