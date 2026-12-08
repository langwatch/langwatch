/**
 * Which projects are personal ones, whose boards always live in Coding agents. The project in
 * view says so itself; any other is read from the organization's scope graph.
 */

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { isPersonalProject } from "../../../model/analytics-personal-project.ts";

/** A predicate over project ids; false until the scope graph names a project personal. */
export function usePersonalProjects({ enabled = true }: { enabled?: boolean } = {}): (
  projectId: string | undefined,
) => boolean {
  const inView = useAnalyticsHost().project();
  const scopeGraph = analyticsApi.organization.getScopeGraph.useQuery({}, { enabled });
  return (projectId) =>
    projectId !== void 0 &&
    ((projectId === inView?.id && !!inView.isPersonal) ||
      isPersonalProject({ graph: scopeGraph.data ?? [], projectId }));
}
