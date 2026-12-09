/**
 * Add existing and Remove from <area> (ADR-003, decision 2): the member's own placements on the
 * Coding agents and LLM Ops sidebars, and the Add existing table over every board the library
 * lists. Pure, so the dialog, the sidebar and their tests read one rule.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import {
  DASHBOARD_SIDEBAR_AREAS,
  type DashboardHomeProduct,
  type DashboardSidebarArea,
} from "@langwatch/dashboard-contract";

import {
  filterLibraryBoards,
  type LibrarySort,
  NO_LIBRARY_FILTERS,
  sortLibraryBoards,
} from "./library-filters.ts";
import { type LibraryBoard, libraryRows } from "./organization-library.ts";

/** The member's additions to and removals from one sidebar, as `boards.sidebarPlacements` says. */
export type SidebarPlacements = {
  readonly addedIds: readonly string[];
  readonly removedIds: readonly string[];
};

export const NO_SIDEBAR_PLACEMENTS: SidebarPlacements = { addedIds: [], removedIds: [] };

/** Whether a product's sidebar takes Add existing and Remove from <area>. */
export function isSidebarArea(product: DashboardHomeProduct): product is DashboardSidebarArea {
  return DASHBOARD_SIDEBAR_AREAS.some((area) => area === product);
}

/** The placements once these boards are added (or removed): the last word on each wins. */
export function placedOnSidebar({
  placements,
  dashboardIds,
  placement,
}: {
  placements: SidebarPlacements;
  dashboardIds: readonly string[];
  placement: "added" | "removed";
}): SidebarPlacements {
  const others = (ids: readonly string[]) => ids.filter((id) => !dashboardIds.includes(id));
  const addedIds = others(placements.addedIds);
  const removedIds = others(placements.removedIds);
  return placement === "added"
    ? { addedIds: [...addedIds, ...dashboardIds], removedIds }
    : { addedIds, removedIds: [...removedIds, ...dashboardIds] };
}

/** Rows the Add existing table shows a page at a time. */
export const ADD_EXISTING_PAGE_SIZE = 10;

/** One row of the Add existing table: the board, and whether the sidebar already lists it. */
export type AddExistingRow = { readonly board: LibraryBoard; readonly isHere: boolean };

/**
 * One page of the Add existing table: every board in the library's order, narrowed by the search
 * over the whole list, then by a pressed header, a page at a time. A page past the end shows the
 * last one.
 */
export function addExistingPage({
  boards,
  hereIds,
  search,
  sort,
  page,
}: {
  boards: readonly LibraryBoard[];
  /** The boards the sidebar lists now, which say "Already here". */
  hereIds: readonly string[];
  search: string;
  sort: LibrarySort | undefined;
  page: number;
}): {
  rows: AddExistingRow[];
  page: number;
  pageCount: number;
  rangeLabel: string;
  pageLabel: string;
} {
  const found = filterLibraryBoards({
    boards: libraryRows({ boards }),
    filters: { ...NO_LIBRARY_FILTERS, search },
    userId: void 0,
  });
  const ordered = sortLibraryBoards({ boards: found, sort });
  const total = ordered.length;
  const pageCount = Math.max(1, Math.ceil(total / ADD_EXISTING_PAGE_SIZE));
  const shown = Math.min(Math.max(1, page), pageCount);
  const start = (shown - 1) * ADD_EXISTING_PAGE_SIZE;
  const here = new Set(hereIds);
  const rows = ordered
    .slice(start, start + ADD_EXISTING_PAGE_SIZE)
    .map((board) => ({ board, isHere: here.has(board.id) }));
  const noun = total === 1 ? "dashboard" : "dashboards";
  const rangeLabel =
    total === 0 ? `0 ${noun}` : `${start + 1} to ${start + rows.length} of ${total} ${noun}`;
  return { rows, page: shown, pageCount, rangeLabel, pageLabel: `Page ${shown} of ${pageCount}` };
}
