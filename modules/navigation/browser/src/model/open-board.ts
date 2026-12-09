/**
 * The board a Dashboards address opens: the chrome it was opened from (ADR-003), else its home
 * product's whatever the address says (ADR-002, decision 8; the prototype's `shellFor`).
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { NavigationHistoryAction } from "./navigation-host.ts";
import {
  isOrganizationDashboardsPath,
  isPathUnder,
  ORGANIZATION_DASHBOARDS_PATH,
  type ProductId,
  productFromPathname,
} from "./products.ts";

/** What the shell knows of the open board: where it lives and whether a project owns its view. */
export type OpenBoard = {
  homeProduct: ProductId;
  /** Shared with its project, so it reads that project whatever project is in view. */
  isProjectShared: boolean;
};

/** Segments under a Dashboards area that name a page, not a board; "new" is an unsaved draft. */
const NON_BOARD_SEGMENTS: ReadonlySet<string> = new Set(["templates", "curated", "new"]);

/**
 * The board id `/dashboards/<id>` or `/:project/dashboards/<id>` names; null for the area itself,
 * its templates, a From LangWatch board and every other address.
 */
export function openBoardIdAt(pathname: string): string | null {
  if (productFromPathname(pathname) !== "dashboards") return null;
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const boardAt = isOrganizationDashboardsPath(pathname) ? 1 : 2;
  if (segments.length !== boardAt + 1) return null;
  const segment = segments[boardAt];
  if (segment === void 0 || NON_BOARD_SEGMENTS.has(segment)) return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Whether the address is a From LangWatch board at the organization level. */
export function isOrganizationCuratedPath(pathname: string): boolean {
  return isPathUnder({ pathname, base: `${ORGANIZATION_DASHBOARDS_PATH}/curated` });
}

/** Whether the address is the unsaved draft board at the organization level. */
export function isOrganizationDraftPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === `${ORGANIZATION_DASHBOARDS_PATH}/new`;
}

/** An address the shell drew, and the product a board there draws because of where it came from. */
export type BoardArrival = { pathname: string; cameFrom: ProductId | null };

/**
 * A board, or a new board, keeps the chrome of the page it was opened from (ADR-003, decision
 * 3). Only a move inside the app carries it: a fresh load, Back and Forward carry none, so the
 * board draws its home, as before. The same board at a moved address keeps what it had.
 */
export function boardArrivalAt({
  left,
  leftChrome,
  pathname,
  historyAction,
}: {
  /** The address the shell is leaving and what it had arrived with. */
  left: BoardArrival;
  /** The product whose chrome that address drew; null when it drew none. */
  leftChrome: ProductId | null;
  pathname: string;
  historyAction: NavigationHistoryAction;
}): BoardArrival {
  const dashboardId = openBoardIdAt(pathname);
  if (dashboardId === null && !isOrganizationDraftPath(pathname)) {
    return { pathname, cameFrom: null };
  }
  if (dashboardId !== null && dashboardId === openBoardIdAt(left.pathname)) {
    return { pathname, cameFrom: left.cameFrom };
  }
  return { pathname, cameFrom: historyAction === "pop" ? null : leftChrome };
}
