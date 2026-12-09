/**
 * The member's own Add existing and Remove from <area> on the Coding agents or LLM Ops sidebar
 * (ADR-003), off `boards.sidebarPlacements`. A removal shows at once and goes back when refused;
 * an add shows once stored. Failures travel raw to the host (#5984).
 */

import type { DashboardHomeProduct } from "@langwatch/dashboard-contract";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { HOME_PRODUCT_LABELS, type LibraryBoard } from "../model/organization-library.ts";
import {
  isSidebarArea,
  NO_SIDEBAR_PLACEMENTS,
  placedOnSidebar,
  type SidebarPlacements,
} from "../model/sidebar-placements.ts";

export type SidebarPlacing = {
  /** None until the read answers, so the homed boards draw first; a failed read keeps none. */
  placements: SidebarPlacements;
  /** Unset where the product's sidebar takes no placements. */
  area:
    | {
        /** Stores the additions; rejects when refused, leaving the sidebar as it was. */
        add: (dashboardIds: readonly string[]) => Promise<void>;
        remove: (board: LibraryBoard) => void;
      }
    | undefined;
};

export function useSidebarPlacements({
  product,
}: {
  product: DashboardHomeProduct;
}): SidebarPlacing {
  const host = useAnalyticsHost();
  const utils = analyticsApi.useUtils();
  const organizationId = host.organizationId() ?? "";
  const homeProduct = isSidebarArea(product) ? product : void 0;
  const input = { organizationId, homeProduct: homeProduct ?? "llm-ops" };
  const read = analyticsApi.boards.sidebarPlacements.useQuery(input, {
    enabled: organizationId !== "" && homeProduct !== void 0,
  });
  if (homeProduct === void 0) {
    return { placements: NO_SIDEBAR_PLACEMENTS, area: void 0 };
  }
  const label = HOME_PRODUCT_LABELS[homeProduct];
  const area = { organizationId, homeProduct };
  const place = (dashboardIds: readonly string[], placement: "added" | "removed") =>
    utils.boards.sidebarPlacements.setData(input, (current) =>
      wire(
        placedOnSidebar({ placements: current ?? NO_SIDEBAR_PLACEMENTS, dashboardIds, placement }),
      ),
    );
  const reread = () => void utils.boards.sidebarPlacements.invalidate(input);

  const add = async (dashboardIds: readonly string[]) => {
    await utils.client.boards.addToSidebar.mutate({ ...area, dashboardIds: [...dashboardIds] });
    place(dashboardIds, "added");
    host.succeeded({ title: `Added to ${label}` });
    reread();
  };

  const remove = (board: LibraryBoard) => {
    const before = utils.boards.sidebarPlacements.getData(input) ?? NO_SIDEBAR_PLACEMENTS;
    place([board.id], "removed");
    utils.client.boards.removeFromSidebar
      .mutate({ ...area, dashboardId: board.id })
      .then(() => {
        host.succeeded({ title: `Removed from ${label}` });
        reread();
      })
      .catch((error: unknown) => {
        // Only this board goes back, so another removal made meanwhile stays.
        utils.boards.sidebarPlacements.setData(input, (current) =>
          wire(
            restored({ current: current ?? NO_SIDEBAR_PLACEMENTS, before, dashboardId: board.id }),
          ),
        );
        host.failed({ error, fallbackTitle: `Couldn't remove ${board.name} from ${label}` });
      });
  };

  return {
    placements: read.data ?? NO_SIDEBAR_PLACEMENTS,
    area: { add, remove },
  };
}

/** The read's own shape, whose lists the cache may hand to a mutable consumer. */
const wire = ({ addedIds, removedIds }: SidebarPlacements) => ({
  addedIds: [...addedIds],
  removedIds: [...removedIds],
});

/** `current` with one board's placement as it was in `before`. */
function restored({
  current,
  before,
  dashboardId,
}: {
  current: SidebarPlacements;
  before: SidebarPlacements;
  dashboardId: string;
}): SidebarPlacements {
  const keep = (ids: readonly string[], was: readonly string[]) => [
    ...ids.filter((id) => id !== dashboardId),
    ...(was.includes(dashboardId) ? [dashboardId] : []),
  ];
  return {
    addedIds: keep(current.addedIds, before.addedIds),
    removedIds: keep(current.removedIds, before.removedIds),
  };
}
