/** Renaming a board from its title, by the rule the library and sidebar menus ask. */

import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import { mayRenameBoard } from "../model/organization-library.ts";
import type { UnsavedBoard } from "./use-board-header-edits.ts";
import { afterDraftWrites } from "./use-draft-board.ts";
import { useLibraryBoardEdits } from "./use-library-board-edits.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/** Renames from the title, or undefined where the reader may not: asked in the project that
 * owns the board, as the library and sidebar menus ask it. */
export function useBoardTitleRename({
  board,
  unsaved,
}: {
  board: SavedBoard;
  unsaved: UnsavedBoard | undefined;
}): ((name: string) => void) | undefined {
  const host = useAnalyticsHost();
  const edits = useLibraryBoardEdits();
  const mayRename = mayRenameBoard({
    board,
    userId: host.userId(),
    mayEditInOwner: host.hasPermissionIn({
      projectId: board.projectId,
      permission: "analytics:update",
    }),
  });
  if (!mayRename) return void 0;
  // A draft's new name is its first edit: it stores the board under that name.
  if (unsaved) {
    return (name) =>
      void unsaved.materialise({ name }).catch((error: unknown) => {
        host.failed({ error, fallbackTitle: "Couldn't save the dashboard" });
      });
  }
  // A board a draft just became takes a rename after the draft's queued writes, never before.
  return (name) =>
    void afterDraftWrites(board.id).then(() =>
      edits.renameBoard({ board: { ...board, project: { id: board.projectId } }, name }),
    );
}
