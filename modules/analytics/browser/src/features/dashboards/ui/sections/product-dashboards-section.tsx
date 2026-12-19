/**
 * An area sidebar's boards (ADR-003, Revisions R3, R6 and R7): My dashboard, then the rest in
 * the member's own order, which they drag, each with the library's "⋮" menu. Every area's "+"
 * offers New dashboard and Add existing; any board, My dashboard too, can be removed.
 */

import { NEW_DASHBOARD_PATH } from "@langwatch/analytics-client";
import type { ProductDashboardsProps } from "@langwatch/analytics-client";
import {
  type DashboardSidebarArea,
  PERSONAL_PROJECT_HOME_PRODUCT,
} from "@langwatch/dashboard-contract";
import { SidebarSectionLabel } from "@langwatch/design-system/app-shell";
import { Box, Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { LayoutDashboard, Lock } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useBoardReader } from "../../behavior/use-board-access.ts";
import { useBoardMenuActions } from "../../behavior/use-board-menu-actions.ts";
import { useDraftBoard } from "../../behavior/use-draft-board.ts";
import { useLibraryBoardEdits } from "../../behavior/use-library-board-edits.ts";
import { useLibraryStars } from "../../behavior/use-library-stars.ts";
import {
  type NewBoardChoices,
  useLibraryCreate,
  useLibraryDuplicate,
} from "../../behavior/use-library-writes.ts";
import {
  type SectionSidebar,
  useProductDashboards,
} from "../../behavior/use-product-dashboards.ts";
import { useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";
import { type StoreProject, useStoreProject } from "../../behavior/use-store-project.ts";
import { DRAFT_SEGMENT, draftBoardPath } from "../../model/boards.ts";
import {
  isOwnMyDashboard,
  type LibraryBoard,
  namesInProduct,
  type SidebarRemoval,
  type SidebarStarring,
} from "../../model/organization-library.ts";
import {
  PRODUCT_BOARDS_SHOWN_MAX,
  sharingTitle,
  sidebarBoardPath,
} from "../../model/product-dashboards.ts";
import { AddDashboardMenu } from "../blocks/add-dashboard-menu.tsx";
import { BoardMenu } from "../blocks/board-menu.tsx";
import {
  SIDEBAR_ROW_ICON_SIZE,
  SidebarLinkRow,
  type SidebarRowDrag,
} from "../blocks/sidebar-link-row.tsx";
import { NewDashboardButton } from "../elements/new-dashboard-button.tsx";
import { StarredRowIcon } from "../elements/sidebar-star.tsx";
import { AddExistingDialog } from "./add-existing-dialog.tsx";
import { BoardMenuDialogs } from "./board-menu-dialogs.tsx";
import { hasSharingChoice, NewDashboardDialog } from "./new-dashboard-dialog.tsx";
import { SortableBoardRows, useBoardRowDrag } from "./sortable-board-rows.tsx";
import { StarOnItems } from "./star-on-items.tsx";

/** One title in every product, never with a project name (the G13 title rule). */
const LABEL = "Dashboards";

export function ProductDashboardsSection({ product }: ProductDashboardsProps) {
  return <AreaDashboardsSection area={product} title={LABEL} />;
}

/**
 * One area's section: its heading and "+", then its rows. In Dashboards the rows are the
 * member's stars, each with a star and Remove from sidebar, and New dashboard is the library's.
 */
export function AreaDashboardsSection({
  area,
  title,
  listLabel = title,
  emptyText = "No dashboards yet",
}: {
  area: DashboardSidebarArea;
  title: string;
  /** The rows' list's name for assistive technology. */
  listLabel?: string;
  emptyText?: string;
}) {
  const host = useAnalyticsHost();
  const {
    boards,
    allBoards,
    isLoaded,
    reorder,
    area: section,
  } = useProductDashboards({
    product: area,
  });
  const store = useStoreProject();
  const stars = useLibraryStars();
  const [isShowingAll, setIsShowingAll] = useState(false);
  const [isNewDialogOpen, setIsNewDialogOpen] = useState(false);
  const [isAddExistingOpen, setIsAddExistingOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<LibraryBoard | undefined>();
  const { duplicateBoard } = useLibraryDuplicate();
  if (!isLoaded) return null;
  const inView = host.project();
  const projectSlug = inView?.slug;
  const isDraftOpen =
    area !== "dashboards" &&
    projectSlug !== void 0 &&
    host.route().params.dashboardId === DRAFT_SEGMENT;
  // Creation waits until the store project is known personal or team, as that fixes the product.
  const mayCreate =
    !!store.storeProject &&
    store.isClassified &&
    (area === "dashboards" ||
      hasSharingChoice({
        product: madeInProduct({ product: area, store }),
        mayShare: store.mayShare,
      }));
  // Dashboards' New dashboard is the library's, where the product is picked and the board starred.
  const openNewDialog = () =>
    area === "dashboards" ? host.navigate(NEW_DASHBOARD_PATH) : setIsNewDialogOpen(true);
  const removal = (board: LibraryBoard): SidebarRemoval | undefined =>
    section && area !== "dashboards"
      ? { label: section.label, onRemove: () => removeFrom({ section, board }) }
      : void 0;
  const starOf = (board: LibraryBoard) => (area === "dashboards" ? stars.starOf(board) : void 0);

  return (
    <VStack as="section" aria-label={title} align="stretch" gap={0.5} width="full">
      <HStack minHeight="28px" paddingX={2} paddingTop={2.5} paddingBottom={0.5} gap={1}>
        <SidebarSectionLabel label={title} />
        {section ? (
          <AddDashboardMenu
            onNewDashboard={mayCreate ? openNewDialog : void 0}
            onAddExisting={() => setIsAddExistingOpen(true)}
          />
        ) : (
          mayCreate && <NewDashboardButton onCreate={openNewDialog} />
        )}
      </HStack>
      {store.error ? <StoreReadError onRetry={store.retry} /> : null}
      {isDraftOpen && (
        <RowList label="New dashboard">
          <DraftRow projectSlug={projectSlug} />
        </RowList>
      )}
      {!(isDraftOpen && boards.length === 0) && (
        <BoardRows
          boards={boards}
          label={listLabel}
          emptyText={emptyText}
          openId={host.route().params.dashboardId}
          hrefOf={(board) => sidebarBoardPath({ area, board, inView })}
          icon={area === "dashboards" ? <StarredRowIcon size={SIDEBAR_ROW_ICON_SIZE} /> : void 0}
          pinsMyDashboard={area !== "dashboards"}
          isShowingAll={isShowingAll}
          onToggleShowAll={() => setIsShowingAll(!isShowingAll)}
          // A copy goes to the store project, so with none nothing is copied.
          onDuplicate={store.storeProject ? duplicateBoard : void 0}
          onDelete={setPendingDelete}
          onReorder={reorder}
          removal={removal}
          starOf={starOf}
        />
      )}
      {isNewDialogOpen && area !== "dashboards" && (
        <ProductNewDashboard
          product={area}
          allBoards={allBoards}
          store={store}
          onClose={() => setIsNewDialogOpen(false)}
        />
      )}
      {isAddExistingOpen && section && (
        <AddExistingDialog
          label={section.label}
          boards={allBoards}
          hereIds={boards.map(({ id }) => id)}
          onlyProjectId={section.sidebar.area === "llm-ops" ? section.sidebar.projectId : void 0}
          onlyInAProject={section.sidebar.area === "dashboards"}
          onAdd={(dashboardIds) =>
            section.placing.add({ sidebar: section.sidebar, label: section.label, dashboardIds })
          }
          onClose={() => setIsAddExistingOpen(false)}
        />
      )}
      <BoardMenuDialogs
        pendingDelete={pendingDelete}
        onSettleDelete={() => setPendingDelete(void 0)}
      />
    </VStack>
  );
}

/** Why "+" is missing: where a board may be made could not be read. Quiet, like the empty line. */
function StoreReadError({ onRetry }: { onRetry: () => void }) {
  return (
    <HStack paddingX={2} paddingY="2px" gap={1}>
      <Text textStyle="bodySm" color="fg.subtle">
        Couldn't check your projects.
      </Text>
      <Button size="xs" variant="ghost" onClick={onRetry}>
        Retry
      </Button>
    </HStack>
  );
}

const removeFrom = ({ section, board }: { section: SectionSidebar; board: LibraryBoard }) =>
  section.placing.remove({ sidebar: section.sidebar, label: section.label, board });

/** The section's boards, the first few then "Show N more", or why there are none. */
function BoardRows({
  boards,
  label,
  emptyText,
  openId,
  hrefOf,
  icon,
  pinsMyDashboard,
  isShowingAll,
  onToggleShowAll,
  onDuplicate,
  onDelete,
  onReorder,
  removal,
  starOf,
}: {
  boards: readonly LibraryBoard[];
  label: string;
  emptyText: string;
  openId: string | undefined;
  /** The board's address in this area, whose chrome it opens in. */
  hrefOf: (board: LibraryBoard) => string;
  /** In place of each row's lock or board icon. */
  icon: ReactNode;
  /** Where My dashboard is homed it stays first; in Dashboards it is a star that moves. */
  pinsMyDashboard: boolean;
  isShowingAll: boolean;
  onToggleShowAll: () => void;
  onDuplicate: ((board: LibraryBoard) => void) | undefined;
  onDelete: (board: LibraryBoard) => void;
  /** The movable boards' ids in their new order, after a drag; unset, no row moves. */
  onReorder: ((ids: readonly string[]) => void) | undefined;
  /** "Remove from <area>" on each row, where the area takes it. */
  removal: (board: LibraryBoard) => SidebarRemoval | undefined;
  /** The member's star, offered as Remove from sidebar in Dashboards. */
  starOf: (board: LibraryBoard) => SidebarStarring | undefined;
}) {
  const host = useAnalyticsHost();
  if (boards.length === 0) {
    return (
      <Text textStyle="bodySm" color="fg.subtle" paddingX={2} paddingY="4px">
        {emptyText}
      </Text>
    );
  }
  const hiddenCount = boards.length - PRODUCT_BOARDS_SHOWN_MAX;
  const shownRows = isShowingAll ? boards : boards.slice(0, PRODUCT_BOARDS_SHOWN_MAX);
  // Every movable row moves once the stored order has loaded.
  const isFixed = (board: LibraryBoard) =>
    !onReorder || (pinsMyDashboard && isOwnMyDashboard({ board, userId: host.userId() }));
  const movableIds = boards.filter((board) => !isFixed(board)).map((board) => board.id);
  const names = new Map(boards.map((board) => [board.id, board.name]));
  return (
    <SortableBoardRows ids={movableIds} names={names} onReorder={(ids) => onReorder?.(ids)}>
      <RowList label={label}>
        {shownRows.map((board) => {
          const row = {
            board,
            href: hrefOf(board),
            isOpen: board.id === openId,
            icon,
            onDuplicate: onDuplicate ? () => onDuplicate(board) : void 0,
            onDelete: () => onDelete(board),
            area: removal(board),
            sidebar: starOf(board),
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
  /** Where the row opens the board: its area's address, which draws that area's chrome. */
  href: string;
  isOpen: boolean;
  onDuplicate: (() => void) | undefined;
  onDelete: () => void;
  /** In place of the lock or board icon, as the Dashboards sidebar's star. */
  icon?: ReactNode;
  /** The member's star, offered in the menu as Remove from sidebar. */
  sidebar?: SidebarStarring | undefined;
  /** "Remove from <area>", out of the member's own sidebar. */
  area?: SidebarRemoval | undefined;
};

/** A board row the member may drag to another place in the section. */
function MovableBoardRow(props: BoardRowProps) {
  const drag = useBoardRowDrag({ id: props.board.id, name: props.board.name });
  return <BoardRow {...props} drag={drag} />;
}

/**
 * A board as a link: a lock on an Only me board, and who sees it on hover. Its "⋮" menu is the
 * library's, with the same rules and "Star on…"; Rename edits the name in place.
 */
function BoardRow({
  board,
  href,
  isOpen,
  onDuplicate,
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
      move: void 0,
      duplicate: onDuplicate,
      delete: onDelete,
    },
  });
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
          starOn={<StarOnItems board={board} />}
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

/** The product a "+" makes its board in: Coding agents for a personal store project. */
function madeInProduct({
  product,
  store,
}: {
  product: ProductDashboardsProps["product"];
  store: StoreProject;
}): ProductDashboardsProps["product"] {
  return store.isPersonalStore ? PERSONAL_PROJECT_HOME_PRODUCT : product;
}

/**
 * The "+" opens the library's create dialog with the product fixed, Coding agents for a personal
 * store project; Create stores the board and opens it at that product's address (ADR-003,
 * Revisions R4), so it stays in that product's chrome.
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
  const creating = useLibraryCreate();
  const { organizationName } = useBoardReader();
  if (!store.storeProject) return null;
  const madeIn = madeInProduct({ product, store });
  const create = (choices: NewBoardChoices) => creating.createBoard({ ...choices, openIn: madeIn });
  return (
    <NewDashboardDialog
      // Fresh defaults, and project, should the store project change after it opened.
      key={`${madeIn}:${store.storeProject.id}`}
      product={madeIn}
      takenNamesIn={(home) => namesInProduct({ boards: allBoards, product: home })}
      projectName={store.storeProject.name}
      isStoreMyPersonalProject={creating.isMyPersonalProject(store.storeProject.id)}
      organizationName={organizationName}
      mayShare={store.mayShare}
      isCreating={creating.isCreating}
      onCreate={create}
      onClose={onClose}
    />
  );
}
