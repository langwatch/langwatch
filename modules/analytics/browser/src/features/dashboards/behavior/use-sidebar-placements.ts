/**
 * The member's own placements on every sidebar here (ADR-003, Revisions R8), off one read. A
 * removal shows at once and goes back when refused; an addition shows once stored. A Dashboards
 * placement is a star, so it also marks the library's row. Failures travel raw to the host.
 */

import type { DashboardSidebar } from "@langwatch/dashboard-contract";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import type { LibraryBoard } from "../model/organization-library.ts";
import {
  type AllSidebarPlacements,
  NO_PLACEMENTS_ANYWHERE,
  placedOnSidebar,
  placementsOn,
  restoredPlacement,
  type SidebarPlacements,
  withPlacementsOn,
} from "../model/sidebar-placements.ts";

export type SidebarPlacing = {
  /** None until the read answers, so the homed boards draw first; a failed read keeps none. */
  all: AllSidebarPlacements;
  /** Stores the additions; rejects when refused, leaving the sidebar as it was. */
  add: (input: {
    sidebar: DashboardSidebar;
    label: string;
    dashboardIds: readonly string[];
  }) => Promise<void>;
  /** Takes a board out at once; puts it back and says so when refused. */
  remove: (input: { sidebar: DashboardSidebar; label: string; board: LibraryBoard }) => void;
};

export function useSidebarPlacements(): SidebarPlacing {
  const host = useAnalyticsHost();
  const utils = analyticsApi.useUtils();
  const organizationId = host.organizationId() ?? "";
  const input = { organizationId };
  const read = analyticsApi.boards.sidebarPlacements.useQuery(input, {
    enabled: organizationId !== "",
  });

  const setOn = (sidebar: DashboardSidebar, next: (now: SidebarPlacements) => SidebarPlacements) =>
    utils.boards.sidebarPlacements.setData(input, (current) => {
      const all = current ?? NO_PLACEMENTS_ANYWHERE;
      return withPlacementsOn({ all, sidebar, next: next(placementsOn({ all, sidebar })) });
    });
  const markStarred = (dashboardIds: readonly string[]) =>
    utils.boards.listInOrganization.setData({ organizationId }, (rows) =>
      rows?.map((row) => (dashboardIds.includes(row.id) ? { ...row, isStarred: true } : row)),
    );
  const reread = (sidebar: DashboardSidebar) => {
    void utils.boards.sidebarPlacements.invalidate(input);
    // The older LLM Ops pins and each project's list read the same star rows.
    if (sidebar.area === "dashboards") {
      void Promise.all([utils.boards.listStarred.invalidate(), utils.boards.getAll.invalidate()]);
    }
  };

  const add: SidebarPlacing["add"] = async ({ sidebar, label, dashboardIds }) => {
    await utils.client.boards.addToSidebar.mutate({
      organizationId,
      sidebar,
      dashboardIds: [...dashboardIds],
    });
    setOn(sidebar, (placements) =>
      placedOnSidebar({ placements, dashboardIds, placement: "added" }),
    );
    if (sidebar.area === "dashboards") markStarred(dashboardIds);
    host.succeeded({ title: `Added to ${label}` });
    reread(sidebar);
  };

  const removeNow = async ({ sidebar, label, board }: Parameters<SidebarPlacing["remove"]>[0]) => {
    // A read already on its way would put the removed board back.
    await utils.boards.sidebarPlacements.cancel(input);
    const all = utils.boards.sidebarPlacements.getData(input) ?? NO_PLACEMENTS_ANYWHERE;
    const before = placementsOn({ all, sidebar });
    const dashboardIds = [board.id];
    setOn(sidebar, (placements) =>
      placedOnSidebar({ placements, dashboardIds, placement: "removed" }),
    );
    try {
      await utils.client.boards.removeFromSidebar.mutate({
        organizationId,
        sidebar,
        dashboardId: board.id,
      });
    } catch (error) {
      // Only this board goes back, so another removal made meanwhile stays.
      setOn(sidebar, (current) => restoredPlacement({ current, before, dashboardId: board.id }));
      host.failed({ error, fallbackTitle: `Couldn't remove ${board.name} from ${label}` });
      return;
    }
    host.succeeded({ title: `Removed from ${label}` });
    reread(sidebar);
  };

  return {
    all: read.data ?? NO_PLACEMENTS_ANYWHERE,
    add,
    remove: (removal) => void removeNow(removal),
  };
}
