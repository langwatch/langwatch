/**
 * The board the address opens, asked of `boards.resolve` while the organization's library is on,
 * and where it was opened from. The shell reads both for the chrome and hands the board to the
 * top bar's project pick through context.
 */

import { createContext, useContext, useState } from "react";

import { useNavigationHost } from "../model/navigation-host.ts";
import {
  type BoardArrival,
  boardArrivalAt,
  isOrganizationCuratedPath,
  type OpenBoard,
  openBoardIdAt,
} from "../model/open-board.ts";
import type { ProductId } from "../model/products.ts";
import { navigationApi } from "./navigation-api.ts";
import { useFollowBoardProject } from "./use-follow-board-project.ts";

/** Every From LangWatch board is homed in LLM Ops and read for the project in view (D5). */
const CURATED_BOARD: OpenBoard = { homeProduct: "llm-ops", isProjectShared: false };

export function useOpenBoard({
  enabled,
  cameFrom,
}: {
  enabled: boolean;
  /** The product the board was opened from, which settles the chrome without its home. */
  cameFrom: ProductId | null;
}): {
  openBoard: OpenBoard | null;
  /** True while the chrome still waits on the board's home; a failed read is no board. */
  isLoading: boolean;
} {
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
  if (enabled && isOrganizationCuratedPath(pathname)) {
    return { openBoard: CURATED_BOARD, isLoading: false };
  }
  if (!asks) return { openBoard: null, isLoading: false };
  if (resolved.data) {
    const { homeProduct, scope } = resolved.data;
    return { openBoard: { homeProduct, isProjectShared: scope === "PROJECT" }, isLoading: false };
  }
  return { openBoard: null, isLoading: cameFrom === null && !resolved.isError };
}

/**
 * The product a board on screen draws because of the page it was opened from, and `noteChrome`,
 * which the shell calls with the product it draws, so the next board opened knows where it came
 * from. Held in this tab's shell only: a reload or a new tab starts with none.
 */
export function useBoardArrival(): {
  cameFrom: ProductId | null;
  noteChrome: (product: ProductId | null) => void;
} {
  const host = useNavigationHost();
  const pathname = host.pathname();
  const historyAction = host.historyAction();
  const [drawn, setDrawn] = useState<DrawnChrome>({ pathname: null, product: null });
  const [arrival, setArrival] = useState<BoardArrival>(() => ({ pathname, cameFrom: null }));
  let current = arrival;
  if (arrival.pathname !== pathname) {
    const leftChrome = drawn.pathname === arrival.pathname ? drawn.product : null;
    current = boardArrivalAt({ left: arrival, leftChrome, pathname, historyAction });
    setArrival(current);
  }
  const noteChrome = (product: ProductId | null) => {
    if (drawn.pathname !== pathname || drawn.product !== product) setDrawn({ pathname, product });
  };
  return { cameFrom: current.cameFrom, noteChrome };
}

type DrawnChrome = { pathname: string | null; product: ProductId | null };

/** The open board the shell resolved; null outside a shell or with no board open. */
export const OpenBoardContext = createContext<OpenBoard | null>(null);

export function useOpenBoardInShell(): OpenBoard | null {
  return useContext(OpenBoardContext);
}
