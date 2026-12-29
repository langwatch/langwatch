/**
 * The board an address opens. Its chrome is in the address (ADR-003, Revisions R4); what the
 * shell still reads of the board is whether it reads the project in view.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { AREA_BOARD_BASES, organizationAreaBoardAt } from "@langwatch/analytics-client";

import {
  isOrganizationDashboardsPath,
  isPathUnder,
  ORGANIZATION_DASHBOARDS_PATH,
  type ProductId,
  productFromPathname,
} from "./products.ts";

/** What the shell knows of the open board: which project it reads, as the top bar says it. */
export type OpenBoard = {
  /** It reads a project the top bar names, so the organization's address keeps the switcher. */
  hasProjectSwitcher: boolean;
  /** Shared with its project, so it reads that project whatever project is in view. */
  isProjectShared: boolean;
};

/** Segments under a project's Dashboards area that name a page, not a board. */
const NON_BOARD_SEGMENTS: ReadonlySet<string> = new Set(["templates", "curated", "new"]);

/**
 * The board id an area's address names (`/dashboards/<id>`, `/coding-agents/dashboards/<id>`,
 * `/gateway/...`, `/governance/...`) or `/:project/dashboards/<id>` does; null for the areas
 * themselves, their templates, a From LangWatch board and every other address.
 */
export function openBoardIdAt(pathname: string): string | null {
  const atArea = organizationAreaBoardAt(pathname);
  if (atArea) return atArea.dashboardId;
  if (productFromPathname(pathname) !== "dashboards") return null;
  if (isOrganizationDashboardsPath(pathname)) return null;
  const segments = pathname.split("/").filter((segment) => segment !== "");
  if (segments.length !== 3) return null;
  const segment = segments[2];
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

/**
 * Where an area's board address goes when the member may not open that area: the board's own
 * address in the Dashboards area, query kept (ADR-003, Revisions R4). Null when the area opens,
 * at the Dashboards area itself, and away from an area's board address.
 */
export function areaBoardFallbackPath({
  pathname,
  search,
  reachableProducts,
}: {
  pathname: string;
  search: string;
  reachableProducts: readonly ProductId[];
}): string | null {
  const atArea = organizationAreaBoardAt(pathname);
  if (!atArea || atArea.area === "dashboards") return null;
  if (reachableProducts.includes(atArea.area)) return null;
  const board = `${AREA_BOARD_BASES.dashboards}/${encodeURIComponent(atArea.dashboardId)}`;
  return `${board}${search}`;
}
