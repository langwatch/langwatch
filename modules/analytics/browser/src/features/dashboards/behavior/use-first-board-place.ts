/**
 * Where a member's first My dashboard goes (ADR-004): the project in view, whose LLM Ops sidebar
 * lists it. With Dashboards on for the organization a personal project is found in Coding agents,
 * which would not list it, so none is made there and the full Dashboards page opens instead.
 */

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { isPersonalProject } from "../../../model/analytics-personal-project.ts";
import { useOrganizationLibraryOpen } from "./use-organization-library-open.ts";

export type FirstBoardPlace = "finding" | "project" | "library";

/** `enabled` false asks nothing: no first board is needed. */
export function useFirstBoardPlace({ enabled }: { enabled: boolean }): FirstBoardPlace {
  const projectId = useAnalyticsHost().project()?.id;
  const library = useOrganizationLibraryOpen({ enabled });
  const graph = analyticsApi.organization.getScopeGraph.useQuery({}, { enabled: library.isOpen });
  if (library.isLoading) return "finding";
  if (!library.isOpen) return "project";
  if (graph.data) {
    return isPersonalProject({ graph: graph.data, projectId }) ? "library" : "project";
  }
  // Unread, a personal project can't be told from a team's, so none is made.
  return graph.isError ? "library" : "finding";
}
