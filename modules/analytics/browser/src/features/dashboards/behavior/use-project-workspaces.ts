/**
 * Whose workspace each project sits in: a personal one, whose boards always live in Coding
 * agents, or a team's. The project in view says when it is personal; any other is read from the
 * organization's scope graph, and is "unknown" until that graph answers. A failed read is said.
 */

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  personalProjectOf,
  type ProjectWorkspace,
  projectWorkspace,
} from "../../../model/analytics-personal-project.ts";

export type ProjectWorkspaces = {
  workspaceOf: (projectId: string | undefined) => ProjectWorkspace;
  /** Whether it is the reader's own personal project, not another member's; false until known. */
  isOwnPersonal: (projectId: string) => boolean;
  /** Why the graph could not be read, after its retries, while none is held; else null. */
  error: unknown;
  retry: () => void;
};

export function useProjectWorkspaces({
  enabled = true,
}: { enabled?: boolean } = {}): ProjectWorkspaces {
  const host = useAnalyticsHost();
  const inView = host.project();
  const scopeGraph = analyticsApi.organization.getScopeGraph.useQuery({}, { enabled });
  return {
    workspaceOf: (projectId) => {
      if (projectId !== void 0 && projectId === inView?.id && inView.isPersonal) return "personal";
      return projectWorkspace({ graph: scopeGraph.data, projectId });
    },
    isOwnPersonal: (projectId) =>
      scopeGraph.data !== void 0 &&
      personalProjectOf({
        graph: scopeGraph.data,
        organizationId: host.organizationId(),
        userId: host.userId(),
      }) === projectId,
    error: scopeGraph.data === void 0 ? scopeGraph.error : null,
    retry: () => void scopeGraph.refetch(),
  };
}
