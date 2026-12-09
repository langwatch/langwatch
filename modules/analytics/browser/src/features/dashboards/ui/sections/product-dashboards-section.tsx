/**
 * Product sidebar "Dashboards" section: My dashboard, then the product's boards in the member's
 * own order, which they drag, each with the library's "⋮" menu on hover. In Coding agents and LLM
 * Ops the member adds existing boards and removes boards, for themselves only (ADR-003).
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { ProductDashboardsProps } from "@langwatch/analytics-client";
import { SidebarSectionLabel } from "@langwatch/design-system/app-shell";
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { LayoutDashboard, Lock } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useBoardReader } from "../../behavior/use-board-access.ts";
import { useBoardMenuActions } from "../../behavior/use-board-menu-actions.ts";
import { useDraftBoard } from "../../behavior/use-draft-board.ts";
import { useLibraryBoardEdits } from "../../behavior/use-library-board-edits.ts";
import {
  type NewBoardChoices,
  useLibraryCreate,
  useLibraryDuplicate,
} from "../../behavior/use-library-writes.ts";
import { useProductDashboards } from "../../behavior/use-product-dashboards.ts";
import { useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";
import { type StoreProject, useStoreProject } from "../../behavior/use-store-project.ts";
import { DRAFT_SEGMENT, draftBoardPath } from "../../model/boards.ts";
import {
  HOME_PRODUCT_LABELS,
  isOwnMyDashboard,
  type LibraryBoard,
  libraryBoardPath,
  namesInProduct,
  type SidebarRemoval,
  type SidebarStarring,
} from "../../model/organization-library.ts";
import { PRODUCT_BOARDS_SHOWN_MAX, sharingTitle } from "../../model/product-dashboards.ts";
import { isSidebarArea } from "../../model/sidebar-placements.ts";
import { AddDashboardMenu } from "../blocks/add-dashboard-menu.tsx";
import { BoardMenu } from "../blocks/board-menu.tsx";
import {
  SIDEBAR_ROW_ICON_SIZE,
  SidebarLinkRow,
  type SidebarRowDrag,
} from "../blocks/sidebar-link-row.tsx";
import { NewDashboardButton } from "../elements/new-dashboard-button.tsx";
import { AddExistingDialog } from "./add-existing-dialog.tsx";
import { BoardMenuDialogs } from "./board-menu-dialogs.tsx";
import { hasSharingChoice, NewDashboardDialog } from "./new-dashboard-dialog.tsx";
import { SortableBoardRows, useBoardRowDrag } from "./sortable-board-rows.tsx";

/** One title in every product, never with a project name (the G13 title rule). */
const LABEL = "Dashboards";

export function ProductDashboardsSection({ product }: ProductDashboardsProps) {
  const host = useAnalyticsHost();
  const { boards, allBoards, isLoaded, reorder, area } = useProductDashboards({ product });
  const store = useStoreProject();
  const [isShowingAll, setIsShowingAll] = useState(false);
  const [isNewDialogOpen, setIsNewDialogOpen] = useState(false);
  const [isAddExistingOpen, setIsAddExistingOpen] = useState(false);
  const [pendingMove, setPendingMove] = useState<LibraryBoard | undefined>();
  const [pendingDelete, setPendingDelete] = useState<LibraryBoard | undefined>();
  const { duplicateBoard } = useLibraryDuplicate();
  if (!isLoaded) return null;
  const projectSlug = host.project()?.slug;
  const isDraftOpen = projectSlug !== void 0 && host.route().params.dashboardId === DRAFT_SEGMENT;
  const mayCreate = !!store.storeProject && hasSharingChoice({ product, mayShare: store.mayShare });
  const openNewDialog = () => setIsNewDialogOpen(true);
  const removal = (board: LibraryBoard): SidebarRemoval | undefined =>
    area && { label: HOME_PRODUCT_LABELS[product], onRemove: () => area.remove(board) };

  return (
    <VStack as="section" aria-label={LABEL} align="stretch" gap={0.5} width="full">
      <HStack minHeight="28px" paddingX={2} paddingTop={2.5} paddingBottom={0.5} gap={1}>
        <SidebarSectionLabel label={LABEL} />
        {area ? (
          <AddDashboardMenu
            onNewDashboard={mayCreate ? openNewDialog : void 0}
            onAddExisting={() => setIsAddExistingOpen(true)}
          />
        ) : (
          mayCreate && <NewDashboardButton onCreate={openNewDialog} />
        )}
      </HStack>
      {isDraftOpen && (
        <RowList label="New dashboard">
          <DraftRow projectSlug={projectSlug} />
        </RowList>
      )}
      {!(isDraftOpen && boards.length === 0) && (
        <BoardRows
          boards={boards}
          openId={host.route().params.dashboardId}
          isShowingAll={isShowingAll}
          onToggleShowAll={() => setIsShowingAll(!isShowingAll)}
          // A copy goes to the store project, so with none nothing is copied.
          onDuplicate={store.storeProject ? duplicateBoard : void 0}
          onMove={setPendingMove}
          onDelete={setPendingDelete}
          onReorder={reorder}
          removal={removal}
        />
      )}
      {isNewDialogOpen && (
        <ProductNewDashboard
          product={product}
          allBoards={allBoards}
          store={store}
          onClose={() => setIsNewDialogOpen(false)}
        />
      )}
      {isAddExistingOpen && area && isSidebarArea(product) && (
        <AddExistingDialog
          product={product}
          boards={allBoards}
          hereIds={boards.map(({ id }) => id)}
          onAdd={area.add}
          onClose={() => setIsAddExistingOpen(false)}
        />
      )}
      <BoardMenuDialogs
        pendingMove={pendingMove}
        onSettleMove={() => setPendingMove(void 0)}
        pendingDelete={pendingDelete}
        onSettleDelete={() => setPendingDelete(void 0)}
      />
    </VStack>
  );
}

/** The section's boards, the first few then "Show N more", or "No dashboards yet". */
function BoardRows({
  boards,
  openId,
  isShowingAll,
  onToggleShowAll,
  onDuplicate,
  onMove,
  onDelete,
  onReorder,
  removal,
}: {
  boards: readonly LibraryBoard[];
  openId: string | undefined;
  isShowingAll: boolean;
  onToggleShowAll: () => void;
  onDuplicate: ((board: LibraryBoard) => void) | undefined;
  onMove: (board: LibraryBoard) => void;
  onDelete: (board: LibraryBoard) => void;
  /** The movable boards' ids in their new order, after a drag; unset, no row moves. */
  onReorder: ((ids: readonly string[]) => void) | undefined;
  /** "Remove from <product>" on each row, where the product takes it. */
  removal: (board: LibraryBoard) => SidebarRemoval | undefined;
}) {
  const host = useAnalyticsHost();
  if (boards.length === 0) {
    return (
      <Text textStyle="bodySm" color="fg.subtle" paddingX={2} paddingY="4px">
        No dashboards yet
      </Text>
    );
  }
  const hiddenCount = boards.length - PRODUCT_BOARDS_SHOWN_MAX;
  const shownRows = isShowingAll ? boards : boards.slice(0, PRODUCT_BOARDS_SHOWN_MAX);
  // My dashboard stays first; every other row moves once the stored order has loaded.
  const isFixed = (board: LibraryBoard) =>
    !onReorder || isOwnMyDashboard({ board, userId: host.userId() });
  const movableIds = boards.filter((board) => !isFixed(board)).map((board) => board.id);
  const names = new Map(boards.map((board) => [board.id, board.name]));
  return (
    <SortableBoardRows ids={movableIds} names={names} onReorder={(ids) => onReorder?.(ids)}>
      <RowList label={LABEL}>
        {shownRows.map((board) => {
          const row = {
            board,
            isOpen: board.id === openId,
            onDuplicate: onDuplicate ? () => onDuplicate(board) : void 0,
            onMove: () => onMove(board),
            onDelete: () => onDelete(board),
            area: removal(board),
          };
          return isFixed(board) ? (
            <BoardRow key={board.id} {...row} />
          ) : (
            <MovableBoardRow key={board.id} {...row} />
          );
        })}
        {hiddenCount > 0 && (
          <Box as="li" listStyleType="none">
            <ToggleRow onClick={onToggleShowAll}>
              {isShowingAll ? "Show less" : `Show ${hiddenCount} more`}
            </ToggleRow>
          </Box>
        )}
      </RowList>
    </SortableBoardRows>
  );
}

type BoardRowProps = {
  board: LibraryBoard;
  isOpen: boolean;
  onDuplicate: (() => void) | undefined;
  onMove: () => void;
  onDelete: () => void;
  /** In place of the lock or board icon, as the Dashboards sidebar's star. */
  icon?: ReactNode;
  /** The member's star, offered in the menu as Remove from sidebar. */
  sidebar?: SidebarStarring | undefined;
  /** "Remove from <product>", out of the member's own sidebar. */
  area?: SidebarRemoval | undefined;
};

/** A board row the member may drag to another place in the section. */
function MovableBoardRow(props: BoardRowProps) {
  const drag = useBoardRowDrag({ id: props.board.id, name: props.board.name });
  return <BoardRow {...props} drag={drag} />;
}

/**
 * A board as a link: a lock on an Only me board, and who sees it on hover. Its "⋮" menu is the
 * library row's, with the same rules; Rename edits the name in place. The Dashboards sidebar's
 * starred rows draw it too.
 */
export function BoardRow({
  board,
  isOpen,
  onDuplicate,
  onMove,
  onDelete,
  icon,
  sidebar,
  area,
  drag,
}: BoardRowProps & { drag?: SidebarRowDrag }) {
  const edits = useLibraryBoardEdits();
  const [isRenaming, setIsRenaming] = useState(false);
  const actions = useBoardMenuActions({
    board,
    on: {
      rename: () => setIsRenaming(true),
      move: onMove,
      duplicate: onDuplicate,
      delete: onDelete,
    },
  });
  const href = libraryBoardPath(board);
  if (!href) return null;
  const Icon = board.scope === "PRIVATE" ? Lock : LayoutDashboard;
  const renaming = {
    onCommit: (name: string) => {
      setIsRenaming(false);
      edits.renameBoard({ board, name });
    },
    onCancel: () => setIsRenaming(false),
  };
  return (
    <SidebarLinkRow
      name={board.name}
      href={href}
      icon={icon ?? <Icon size={SIDEBAR_ROW_ICON_SIZE} />}
      iconTitle={sharingTitle(board)}
      isActive={isOpen}
      menu={
        <BoardMenu
          name={board.name}
          actions={{ ...actions, ...(sidebar ? { sidebar } : {}), ...(area ? { area } : {}) }}
        />
      }
      renaming={isRenaming ? renaming : void 0}
      drag={isRenaming ? void 0 : drag}
    />
  );
}

/**
 * The new board in view, listed while nothing is stored; its own row takes over once it is. Its
 * "⋮" offers Rename, which stores it under that name, and Delete, which throws it away.
 */
function DraftRow({ projectSlug }: { projectSlug: string }) {
  const host = useAnalyticsHost();
  const saved = useSavedDashboards();
  const draft = useDraftBoard({ takenNames: saved.boards.map(({ name }) => name) });
  const [isRenaming, setIsRenaming] = useState(false);
  if (draft.savedId !== void 0) return null;
  const renaming = {
    onCommit: (name: string) => {
      setIsRenaming(false);
      draft.materialise({ name }).catch((error: unknown) => {
        host.failed({ error, fallbackTitle: "Couldn't rename the dashboard" });
      });
    },
    onCancel: () => setIsRenaming(false),
  };
  return (
    <SidebarLinkRow
      name={draft.board.name}
      href={draftBoardPath({ projectSlug })}
      icon={<LayoutDashboard size={SIDEBAR_ROW_ICON_SIZE} />}
      isActive
      menu={
        <BoardMenu
          name={draft.board.name}
          actions={{
            onRename: () => setIsRenaming(true),
            ...(draft.isStoring ? {} : { remove: { onDelete: draft.discard } }),
          }}
        />
      }
      renaming={isRenaming ? renaming : void 0}
    />
  );
}

/** "Show N more" / "Show less". */
function ToggleRow({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button
      variant="plain"
      height="auto"
      justifyContent="flex-start"
      gap={1}
      paddingX={2}
      paddingY="4px"
      width="full"
      textStyle="bodySm"
      color="fg.subtle"
      _hover={{ color: "fg.muted" }}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function RowList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <VStack as="ul" aria-label={label} align="stretch" gap={0.5} margin={0} padding={0}>
      {children}
    </VStack>
  );
}

/**
 * The "+" opens the library's create dialog with the product fixed; Create stores the board and
 * opens it. In LLM Ops inside the store project, or in the personal project in view, it opens at
 * that project's address: a personal project is in view only while the address names it.
 */
function ProductNewDashboard({
  product,
  allBoards,
  store,
  onClose,
}: {
  product: ProductDashboardsProps["product"];
  allBoards: readonly LibraryBoard[];
  store: StoreProject;
  onClose: () => void;
}) {
  const host = useAnalyticsHost();
  const creating = useLibraryCreate();
  const { organizationName } = useBoardReader();
  if (!store.storeProject) return null;
  const inView = host.project();
  const isOwnAddress = product === "llm-ops" || !!inView?.isPersonal;
  const atProjectAddress = isOwnAddress && inView?.id === store.storeProject.id;
  const create = (choices: NewBoardChoices) =>
    creating.createBoard({ ...choices, atProjectAddress });
  return (
    <NewDashboardDialog
      product={product}
      takenNamesIn={(home) => namesInProduct({ boards: allBoards, product: home })}
      projectName={store.storeProject.name}
      organizationName={organizationName}
      mayShare={store.mayShare}
      isCreating={creating.isCreating}
      onCreate={create}
      onClose={onClose}
    />
  );
}
