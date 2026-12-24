/**
 * A board's icon, chosen from the header's picker and stored through `boards.update` in the
 * project that owns the board. While a save runs the board shows the pick; a refused save
 * travels raw to the host (#5984) and the stored icon shows again.
 * @see modules/dashboard/specs/dashboard-icons.feature
 */

import type { DashboardIcon } from "@langwatch/dashboard-contract";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import type { UnsavedBoard } from "./use-board-header-edits.ts";
import { afterDraftWrites } from "./use-draft-board.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

function useStoredIcon({ board }: { board: Pick<SavedBoard, "id" | "projectId" | "icon"> }) {
  const host = useAnalyticsHost();
  const utils = analyticsApi.useUtils();
  const update = analyticsApi.boards.update.useMutation({
    // One save at a time per board, in the order picked, so the last pick is the one kept.
    scope: { id: `dashboard-icon:${board.id}` },
    // Returned, so the pick stays shown until the lists hold it: the sidebar reads the library.
    onSuccess: () =>
      Promise.all([
        utils.boards.getAll.invalidate(),
        utils.boards.listStarred.invalidate(),
        utils.boards.listInOrganization.invalidate(),
      ]),
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't change the icon" }),
  });

  const shown = update.isPending ? (update.variables.icon ?? null) : (board.icon ?? null);
  return {
    icon: shown,
    /** Compared with the pick on screen, so going back to the stored icon mid-save still counts. */
    saveIcon: (next: DashboardIcon | null) => {
      if (next === shown) return;
      update.mutate({ projectId: board.projectId, dashboardId: board.id, icon: next });
    },
  };
}

/**
 * The icon beside the title and, where the reader may change it, how. It is metadata, so it needs
 * only the permission in the project that owns the board; My dashboard keeps its name but takes
 * an icon. A draft's pick stores the board with it, a stored board's follows the draft's writes.
 */
export function useBoardTitleIcon({
  board,
  unsaved,
}: {
  board: SavedBoard;
  unsaved: UnsavedBoard | undefined;
}) {
  const host = useAnalyticsHost();
  const stored = useStoredIcon({ board });
  const icon = unsaved ? (board.icon ?? null) : stored.icon;
  if (!host.hasPermissionIn({ projectId: board.projectId, permission: "analytics:update" })) {
    return { icon };
  }
  const onPickIcon = (next: DashboardIcon | null) => {
    if (unsaved) {
      unsaved.materialise({ icon: next }).catch((error: unknown) => {
        host.failed({ error, fallbackTitle: "Couldn't save the dashboard" });
      });
    } else {
      void afterDraftWrites(board.id).then(() => stored.saveIcon(next));
    }
  };
  return { icon, onPickIcon };
}
