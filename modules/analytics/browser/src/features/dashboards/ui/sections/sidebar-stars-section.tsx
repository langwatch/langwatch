/**
 * The organization's Dashboards sidebar, under "All dashboards": the boards the member starred
 * (ADR-003, decision 2), each a link to the board's own address with a star, and the library's
 * "⋮" menu with Remove from sidebar. Read off the library's list, so a star shows here at once.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { VStack } from "@langwatch/design-system/primitives";
import { Star } from "lucide-react";
import { useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useLibraryStars, useStarredLibraryBoards } from "../../behavior/use-library-stars.ts";
import { useLibraryDuplicate } from "../../behavior/use-library-writes.ts";
import { useStoreProject } from "../../behavior/use-store-project.ts";
import type { LibraryBoard } from "../../model/organization-library.ts";
import { SIDEBAR_ROW_ICON_SIZE } from "../blocks/sidebar-link-row.tsx";
import { BoardMenuDialogs } from "./board-menu-dialogs.tsx";
import { BoardRow } from "./product-dashboards-section.tsx";

export function SidebarStarsSection() {
  const host = useAnalyticsHost();
  const boards = useStarredLibraryBoards();
  const stars = useLibraryStars();
  const { storeProject } = useStoreProject();
  const { duplicateBoard } = useLibraryDuplicate();
  const [pendingMove, setPendingMove] = useState<LibraryBoard | undefined>();
  const [pendingDelete, setPendingDelete] = useState<LibraryBoard | undefined>();
  const openId = host.route().params.dashboardId;
  return (
    <>
      {boards.length > 0 && (
        <VStack
          as="ul"
          aria-label="Starred dashboards"
          align="stretch"
          gap={0.5}
          width="full"
          margin={0}
          padding={0}
        >
          {boards.map((board) => (
            <BoardRow
              key={board.id}
              board={board}
              isOpen={board.id === openId}
              icon={<Star size={SIDEBAR_ROW_ICON_SIZE} />}
              sidebar={stars.starOf(board)}
              // A copy goes to the store project, so with none nothing is copied.
              onDuplicate={storeProject ? () => duplicateBoard(board) : void 0}
              onMove={() => setPendingMove(board)}
              onDelete={() => setPendingDelete(board)}
            />
          ))}
        </VStack>
      )}
      <BoardMenuDialogs
        pendingMove={pendingMove}
        onSettleMove={() => setPendingMove(void 0)}
        pendingDelete={pendingDelete}
        onSettleDelete={() => setPendingDelete(void 0)}
      />
    </>
  );
}
