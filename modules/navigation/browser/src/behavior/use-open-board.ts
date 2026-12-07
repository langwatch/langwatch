/**
 * The board the address opens, asked of `boards.resolve` while the organization's library is on.
 * The shell reads it for the chrome and hands it to the top bar's project pick through context.
 */

import { createContext, useContext, useState } from "react";

import { type NavigationHistoryAction, useNavigationHost } from "../model/navigation-host.ts";
import {
  isOrganizationCuratedPath,
  isOrganizationDraftPath,
  type OpenBoard,
  openBoardIdAt,
} from "../model/open-board.ts";
import { navigationApi } from "./navigation-api.ts";
import { useFollowBoardProject } from "./use-follow-board-project.ts";

/** Every From LangWatch board is homed in LLM Ops and read for the project in view (D5). */
const CURATED_BOARD: OpenBoard = { homeProduct: "llm-ops", isProjectShared: false };

export function useOpenBoard({ enabled }: { enabled: boolean }): {
  openBoard: OpenBoard | null;
  /** True while the board's home is still being asked; a failed read is no board. */
  isLoading: boolean;
} {
  const host = useNavigationHost();
  const pathname = host.pathname();
  const organizationId = host.organization()?.id ?? "";
  const dashboardId = openBoardIdAt(pathname) ?? "";
  const stayingId = useStayingBoardId({
    pathname,
    dashboardId,
    historyAction: host.historyAction(),
  });
  const isStaying = dashboardId !== "" && dashboardId === stayingId;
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
  if (isStaying) {
    // Only the chrome stays; the read still runs for the board's scope and its project.
    const isProjectShared = resolved.data?.scope === "PROJECT";
    return { openBoard: { homeProduct: "dashboards", isProjectShared }, isLoading: false };
  }
  if (resolved.data) {
    const { homeProduct, scope } = resolved.data;
    return { openBoard: { homeProduct, isProjectShared: scope === "PROJECT" }, isLoading: false };
  }
  return { openBoard: null, isLoading: !resolved.isError };
}

/**
 * The board the draft at `/dashboards/new` was stored as: the address replaced in place, not
 * Back or a link, until the address moves on. It keeps the Dashboards chrome, so the open widget
 * editor stays mounted; the board's home product applies the next time it is opened (ADR-002).
 */
function useStayingBoardId({
  pathname,
  dashboardId,
  historyAction,
}: {
  pathname: string;
  dashboardId: string;
  historyAction: NavigationHistoryAction;
}): string | null {
  const [at, setAt] = useState<StayingReading>(() => ({ pathname, staying: null }));
  if (at.pathname === pathname) return at.staying;
  const isStored =
    dashboardId !== "" && historyAction === "replace" && isOrganizationDraftPath(at.pathname);
  const next: StayingReading = { pathname, staying: isStored ? dashboardId : null };
  setAt(next);
  return next.staying;
}

type StayingReading = { pathname: string; staying: string | null };

/** The open board the shell resolved; null outside a shell or with no board open. */
export const OpenBoardContext = createContext<OpenBoard | null>(null);

export function useOpenBoardInShell(): OpenBoard | null {
  return useContext(OpenBoardContext);
}
