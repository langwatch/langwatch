/**
 * "Star on…" (ADR-003, Revisions R8, R11): the areas, and the projects that matter to the board,
 * each ticked where the board is in that sidebar for them. A tick is Add existing, an untick is
 * Remove from <area>; the Dashboards tick is the library's own star, so both stay in step.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { DashboardProject, DashboardSidebar } from "@langwatch/dashboard-contract";
import { useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { type AnalyticsHostProject, useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  type AnalyticsScopeGraph,
  isPersonalProject,
} from "../../../model/analytics-personal-project.ts";
import type { LibraryBoard } from "../model/organization-library.ts";
import {
  isOnSidebar,
  placementsOn,
  type StarOnArea,
  starOnAreas,
  starredOnProjects,
} from "../model/sidebar-placements.ts";
import { useLibraryStars } from "./use-library-stars.ts";
import { useSidebarPlacements } from "./use-sidebar-placements.ts";

/** One entry of "Star on…": where, whether the board is there for me, and the tick. */
export type StarOnTarget = {
  key: string;
  label: string;
  isStarred: boolean;
  onToggle: () => void;
};

/**
 * Gateway and Governance are offered where the member holds the permission their product asks
 * (the navigation registry's gates); the host names no product reach of its own.
 */
const AREA_PERMISSIONS = { gateway: "virtualKeys:view", governance: "governance:view" } as const;

/** A personal project, the one in view or any the scope graph names; "Star on…" offers none. */
function isPersonalIn({
  inView,
  graph,
  projectId,
}: {
  inView: AnalyticsHostProject | undefined;
  graph: AnalyticsScopeGraph;
  projectId: string;
}): boolean {
  if (inView?.isPersonal === true && inView.id === projectId) return true;
  return isPersonalProject({ graph, projectId });
}

/**
 * The projects starred on since the submenu opened: an untick keeps its row, so it can be ticked
 * back. The submenu unmounts on close (`BoardMenu`'s `unmountOnExit`), which forgets them.
 */
function useListedWhileOpen(projects: readonly DashboardProject[]): readonly DashboardProject[] {
  const [listed, setListed] = useState<readonly DashboardProject[]>([]);
  const added = projects.filter(({ id }) => !listed.some((project) => project.id === id));
  if (added.length > 0) setListed([...listed, ...added]);
  return [...listed, ...added];
}

export function useStarOn({ board }: { board: LibraryBoard }): readonly StarOnTarget[] {
  const host = useAnalyticsHost();
  const organizationId = host.organizationId() ?? "";
  const enabled = organizationId !== "";
  const placing = useSidebarPlacements();
  const star = useLibraryStars().starOf(board);
  // The host reads the same graph for the project in view, so this asks nothing new.
  const graph = analyticsApi.organization.getScopeGraph.useQuery({}, { enabled }).data;
  const inView = host.project();
  const userId = host.userId();
  const starredOn = useListedWhileOpen(
    graph ? starredOnProjects({ boardId: board.id, all: placing.all, graph }) : [],
  );
  const areas = starOnAreas({
    board,
    inView: inView && { id: inView.id, slug: inView.slug, name: inView.name },
    starredOn,
    // Until the graph answers, any project may be another member's personal one: offer none.
    isPersonal: (projectId) => !graph || isPersonalIn({ inView, graph, projectId }),
    mayOpen: (area) => host.hasPermission(AREA_PERMISSIONS[area]),
  });

  const targetOf = ({ key, label, sidebar }: StarOnArea): StarOnTarget | undefined => {
    if (sidebar.area === "dashboards") {
      return star && { key, label, isStarred: star.isStarred, onToggle: star.onToggle };
    }
    const placements = placementsOn({ all: placing.all, sidebar });
    const isStarred = isOnSidebar({ board, sidebar, placements, userId });
    return { key, label, isStarred, onToggle: () => toggle({ sidebar, label, isStarred }) };
  };
  const toggle = ({
    sidebar,
    label,
    isStarred,
  }: {
    sidebar: DashboardSidebar;
    label: string;
    isStarred: boolean;
  }) => {
    if (isStarred) {
      placing.remove({ sidebar, label, board });
      return;
    }
    placing.add({ sidebar, label, dashboardIds: [board.id] }).catch((error: unknown) => {
      host.failed({ error, fallbackTitle: `Couldn't add ${board.name} to ${label}` });
    });
  };

  return areas.flatMap((area) => targetOf(area) ?? []);
}
