/**
 * The one rule for whether insight draws or reads anything: `release_insights` answered on,
 * `analytics:view`, and a project that is not an aggregate. False while the flag is loading.
 * @see modules/insight/specs/insight-inbox.feature
 */

import { isAggregateProjectKind } from "@langwatch/project-contract";

import { useInsightHost } from "../model/insight-host.ts";

/**
 * Why insight draws nothing. "off" is any closed gate (no project, the flag off or still
 * loading, no `analytics:view`), checked first; only a member past every gate on an
 * aggregate project is told "aggregate", which the page says out loud.
 */
export function useInsightsUnavailable(): "aggregate" | "off" | undefined {
  const host = useInsightHost();
  const project = host.project();
  const open =
    project !== undefined && host.isEnabled() === true && host.hasPermission("analytics:view");
  if (!open) return "off";
  return isAggregateProjectKind(project.kind) ? "aggregate" : undefined;
}

/** Whether the bell, the Insights page and a board's Daily insights show in this project. */
export function useInsightsShown(): boolean {
  return useInsightsUnavailable() === undefined;
}
