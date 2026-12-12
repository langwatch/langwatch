/**
 * "Star on…" (ADR-003, Revisions R8): every area whose sidebar the member may place a board on,
 * each ticked where the board is in that sidebar for them. A tick is Add existing, an untick is
 * Remove from <area>; the Dashboards tick is the library's own star, so both stay in step.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { DashboardSidebar } from "@langwatch/dashboard-contract";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { type LibraryBoard, libraryBoardOf } from "../model/organization-library.ts";
import {
  isOnSidebar,
  placementsOn,
  type StarOnArea,
  starOnAreas,
} from "../model/sidebar-placements.ts";
import { useLibraryStars } from "./use-library-stars.ts";
import { useProjectWorkspaces } from "./use-project-workspaces.ts";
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

export function useStarOn({ board }: { board: LibraryBoard }): readonly StarOnTarget[] {
  const host = useAnalyticsHost();
  const organizationId = host.organizationId() ?? "";
  const enabled = organizationId !== "";
  const placing = useSidebarPlacements();
  const star = useLibraryStars().starOf(board);
  const list = analyticsApi.boards.listInOrganization.useQuery({ organizationId }, { enabled });
  const stores = analyticsApi.boards.storeProjects.useQuery({ organizationId }, { enabled });
  // The host reads the same graph for the project in view, so this asks nothing new.
  const { workspaceOf } = useProjectWorkspaces({ enabled });
  const userId = host.userId();
  const areas = starOnAreas({
    boards: (list.data ?? []).map(libraryBoardOf),
    storeProjects: stores.data ?? [],
    // "Star on…" offers no personal project's area.
    isPersonal: (projectId) => workspaceOf(projectId) === "personal",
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
