/**
 * The board the address opens, asked of `boards.resolve` while the organization's library is on.
 * The chrome is in the address (ADR-003, Revisions R4); the shell hands the board to the top
 * bar's project pick through context, and an area the member may not open falls back here.
 */

import { followsProjectInView } from "@langwatch/analytics-client";
import { createContext, useContext, useEffect, useRef } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import {
  areaBoardFallbackPath,
  isOrganizationCuratedPath,
  type OpenBoard,
  openBoardIdAt,
} from "../model/open-board.ts";
import { isOrganizationDashboardsPath } from "../model/products.ts";
import { navigationApi } from "./navigation-api.ts";
import { useFollowBoardProject } from "./use-follow-board-project.ts";
import { useReachableProducts } from "./use-reachable-products.ts";

/** Every From LangWatch board is homed in LLM Ops and read for the project in view (D5). */
const CURATED_BOARD: OpenBoard = { hasProjectSwitcher: true, isProjectShared: false };

export function useOpenBoard({ enabled }: { enabled: boolean }): OpenBoard | null {
  const host = useNavigationHost();
  const pathname = host.pathname();
  const organizationId = host.organization()?.id ?? "";
  const dashboardId = openBoardIdAt(pathname) ?? "";
  const asks = enabled && organizationId !== "" && dashboardId !== "";
  const resolved = navigationApi.boards.resolve.useQuery(
    { organizationId, dashboardId },
    { enabled: asks },
  );
  useFollowBoardProject({ board: asks ? resolved.data : void 0 });
  if (enabled && isOrganizationCuratedPath(pathname)) return CURATED_BOARD;
  if (!asks || !resolved.data) return null;
  const board = resolved.data;
  // It reads my personal project whatever is in view, so the top bar offers no project to switch.
  if (board.project?.isOwnPersonal && isOrganizationDashboardsPath(pathname)) return null;
  return {
    hasProjectSwitcher: board.homeProduct === "llm-ops" || followsProjectInView(board),
    isProjectShared: board.scope === "PROJECT",
  };
}

/**
 * Where an area's board address goes when the member may not open that area; pending while the
 * products they may open are still asked, so the refused area's chrome never flashes.
 */
export function useAreaBoardFallback(): { destination: string | null; isPending: boolean } {
  const host = useNavigationHost();
  const { reachableProducts, isLoading } = useReachableProducts();
  const destination = areaBoardFallbackPath({
    pathname: host.pathname(),
    search: host.search(),
    reachableProducts,
  });
  if (destination === null) return { destination: null, isPending: false };
  return isLoading ? { destination: null, isPending: true } : { destination, isPending: false };
}

/** Replaces an area's board address the member may not open with the board's own address. */
export function useAreaBoardFallbackRedirect(): void {
  const host = useNavigationHost();
  const { destination } = useAreaBoardFallback();
  const replaced = useRef<string | null>(null);
  useEffect(() => {
    if (destination === null || replaced.current === destination) return;
    replaced.current = destination;
    host.replace(destination);
  }, [host, destination]);
}

/** The open board the shell resolved; null outside a shell or with no board open. */
export const OpenBoardContext = createContext<OpenBoard | null>(null);

export function useOpenBoardInShell(): OpenBoard | null {
  return useContext(OpenBoardContext);
}
