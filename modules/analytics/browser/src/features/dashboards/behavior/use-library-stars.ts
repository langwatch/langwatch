/**
 * The member's stars from All dashboards and the Dashboards sidebar (ADR-003, decision 2): both
 * read the library's one list, so a star shows in each at once and goes back when refused.
 * Failures travel raw to the host (#5984).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { useUiAnalytics } from "@langwatch/browser-host/analytics";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { dashboardFavourited } from "../model/dashboard-usage-events.ts";
import {
  type LibraryBoard,
  libraryBoardOf,
  type SidebarStarring,
  starredLibraryBoards,
} from "../model/organization-library.ts";

export function useLibraryStars() {
  const host = useAnalyticsHost();
  const analytics = useUiAnalytics();
  const utils = analyticsApi.useUtils();
  const organizationId = host.organizationId() ?? "";

  const mark = ({ dashboardId, isStarred }: { dashboardId: string; isStarred: boolean }) =>
    utils.boards.listInOrganization.setData({ organizationId }, (rows) =>
      rows?.map((row) => (row.id === dashboardId ? { ...row, isStarred } : row)),
    );

  const setStarred = ({ board, projectId, isStarred }: StarWrite) => {
    mark({ dashboardId: board.id, isStarred });
    const input = { projectId, star: { kind: "board" as const, dashboardId: board.id } };
    // The client, not a mutation hook, so each click settles on its own when clicks overlap.
    const write = isStarred
      ? utils.client.boards.star.mutate(input)
      : utils.client.boards.unstar.mutate(input);
    write
      .then(() => {
        analytics.track(dashboardFavourited({ starred: isStarred }));
        host.succeeded({ title: isStarred ? "Added to the sidebar" : "Removed from the sidebar" });
        // The older LLM Ops pins and each project's list read the same star rows.
        void Promise.all([utils.boards.listStarred.invalidate(), utils.boards.getAll.invalidate()]);
      })
      .catch((error: unknown) => {
        mark({ dashboardId: board.id, isStarred: !isStarred });
        host.failed({ error, fallbackTitle: "Couldn't change your sidebar" });
      });
  };

  /** The board's star, where the member reads the project that owns it, which stores it. */
  const starOf = (board: LibraryBoard): SidebarStarring | undefined => {
    if (!board.project) return void 0;
    const projectId = board.project.id;
    const isStarred = board.isStarred === true;
    return {
      isStarred,
      onToggle: () => setStarred({ board, projectId, isStarred: !isStarred }),
    };
  };

  return { starOf };
}

type StarWrite = { board: LibraryBoard; projectId: string; isStarred: boolean };

/** The boards the member starred, for the Dashboards sidebar, off the library's own list. */
export function useStarredLibraryBoards(): readonly LibraryBoard[] {
  const host = useAnalyticsHost();
  const organizationId = host.organizationId() ?? "";
  const list = analyticsApi.boards.listInOrganization.useQuery(
    { organizationId },
    { enabled: organizationId !== "" },
  );
  return starredLibraryBoards((list.data ?? []).map(libraryBoardOf));
}
