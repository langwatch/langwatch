/**
 * One area's boards for its sidebar's Dashboards section, off `boards.listInOrganization`, for
 * the project in view, in the member's own order, which a drag rewrites at once, with their own
 * placements on it (ADR-003, Revisions R3 and R8). Dashboards lists the member's stars.
 */

import type { DashboardSidebar, DashboardSidebarArea } from "@langwatch/dashboard-contract";
import { useRef, useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { type LibraryBoard, libraryBoardOf } from "../model/organization-library.ts";
import { nextSidebarOrder, productSidebarBoards } from "../model/product-dashboards.ts";
import {
  NO_SIDEBAR_PLACEMENTS,
  placementsOn,
  sidebarLabel,
  sidebarOf,
} from "../model/sidebar-placements.ts";
import { type SidebarPlacing, useSidebarPlacements } from "./use-sidebar-placements.ts";

type SaveQueue = { confirmed: readonly string[]; isSaving: boolean; waiting?: string[] };

/** The section's own sidebar, what it is called, and the member's placements on it. */
export type SectionSidebar = {
  sidebar: DashboardSidebar;
  /** "Coding agents", "Gateway", a project's name, or "Dashboards". */
  label: string;
  placing: SidebarPlacing;
};

export function useProductDashboards({ product }: { product: DashboardSidebarArea }): {
  boards: readonly LibraryBoard[];
  /** Every board the library lists, for numbering a new one in any product. */
  allBoards: readonly LibraryBoard[];
  /** False while the list loads or after it failed, so the section draws nothing. */
  isLoaded: boolean;
  /**
   * Stores the movable boards' new order; the section shows it before the server answers.
   * Unset until the stored order loads, so a save cannot drop another project's slots.
   */
  reorder: ((shownIds: readonly string[]) => void) | undefined;
  /** Add existing and Remove from <area>; unset in LLM Ops with no project in view. */
  area: SectionSidebar | undefined;
} {
  const host = useAnalyticsHost();
  const organizationId = host.organizationId() ?? "";
  const utils = analyticsApi.useUtils();
  const list = analyticsApi.boards.listInOrganization.useQuery(
    { organizationId },
    { enabled: organizationId !== "" },
  );
  const orderInput = { organizationId, homeProduct: product };
  const scope = `${organizationId}:${product}`;
  const order = analyticsApi.boards.sidebarOrder.useQuery(orderInput, {
    enabled: organizationId !== "",
  });
  const save = analyticsApi.boards.reorderSidebar.useMutation();
  const placing = useSidebarPlacements();
  const inView = host.project();
  const sidebar = sidebarOf({ area: product, projectId: inView?.id });
  // While saves are out, the section shows the latest drag's order from here, not the read.
  const [unsaved, setUnsaved] = useState<Readonly<Record<string, readonly string[]>>>({});
  // Per organization and product: the order the server last confirmed, whether a save is out,
  // and the latest drag's order waiting for it, so saves reach the server in drag order.
  const saves = useRef(new Map<string, SaveQueue>());
  const stored = order.data?.dashboardIds ?? [];
  const shown = unsaved[scope] ?? stored;
  const allBoards = (list.data ?? []).map(libraryBoardOf);
  const boards = productSidebarBoards({
    boards: allBoards,
    product,
    userId: host.userId(),
    projectId: inView?.id,
    order: shown,
    placements: sidebar ? placementsOn({ all: placing.all, sidebar }) : NO_SIDEBAR_PLACEMENTS,
  });

  const reorder = (shownIds: readonly string[]) => {
    const queue = saves.current.get(scope) ?? { confirmed: stored, isSaving: false };
    saves.current.set(scope, queue);
    // With no save out, the read holds what the server stored.
    if (!queue.isSaving) queue.confirmed = stored;
    const dashboardIds = nextSidebarOrder({ stored: shown, shown: shownIds });
    setUnsaved((current) => ({ ...current, [scope]: dashboardIds }));

    // Once the queue is empty, the read gets the confirmed order and the section shows it again.
    const send = (ids: string[]) => {
      queue.isSaving = true;
      const settle = () => {
        queue.isSaving = false;
        const waiting = queue.waiting;
        queue.waiting = void 0;
        if (waiting) return send(waiting);
        utils.boards.sidebarOrder.setData(orderInput, { dashboardIds: [...queue.confirmed] });
        setUnsaved(({ [scope]: _settled, ...rest }) => rest);
      };
      save
        .mutateAsync({ ...orderInput, dashboardIds: ids })
        .then(() => {
          queue.confirmed = ids;
          settle();
        })
        .catch((error: unknown) => {
          host.failed({ error, fallbackTitle: "Couldn't save the order of your dashboards" });
          settle();
        });
    };
    if (queue.isSaving) queue.waiting = dashboardIds;
    else send(dashboardIds);
  };

  // A failed order read lists the boards by name rather than hiding the section.
  const isOrderSettled = order.data !== void 0 || order.isError;
  return {
    boards,
    allBoards,
    isLoaded: list.data !== void 0 && isOrderSettled,
    reorder: order.data !== void 0 ? reorder : void 0,
    area: sidebar && {
      sidebar,
      label: sidebarLabel({ sidebar, projectName: inView?.name }),
      placing,
    },
  };
}
