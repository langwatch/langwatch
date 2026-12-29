/**
 * An area sidebar's boards (ADR-003, Revisions R6 and R7; ADR-004): those made there, in the
 * member's own order, which they drag, each with the library's "⋮" menu. A product's "+" offers New
 * dashboard and Add existing, and any board can be removed; Dashboards' "+" makes a new one.
 */

import { NEW_DASHBOARD_PATH } from "@langwatch/analytics-client";
import type { AllDashboardsLink, ProductDashboardsProps } from "@langwatch/analytics-client";
import type { DashboardProject, DashboardSidebarArea } from "@langwatch/dashboard-contract";
import {
  SidebarSectionHeading,
  type SidebarSectionHeadingLink,
} from "@langwatch/design-system/app-shell";
import { Box, Button, Text, VStack } from "@langwatch/design-system/primitives";
import { LayoutDashboard, type LucideIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useBoardReader } from "../../behavior/use-board-access.ts";
import { useBoardMenuActions } from "../../behavior/use-board-menu-actions.ts";
import { useDraftBoard } from "../../behavior/use-draft-board.ts";
import { useLibraryBoardEdits } from "../../behavior/use-library-board-edits.ts";
import {
  type NewBoardChoices,
  type PersonalProjectRead,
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
} from "../../model/organization-library.ts";
import {
  PRODUCT_BOARDS_SHOWN_MAX,
  sharingTitle,
  sidebarBoardPath,
} from "../../model/product-dashboards.ts";
import { AddDashboardMenu } from "../blocks/add-dashboard-menu.tsx";
import { BoardMenu } from "../blocks/board-menu.tsx";
import type { PersonalProjectHold } from "../blocks/personal-project-hold.tsx";
import {
  SIDEBAR_ROW_ICON_SIZE,
  SidebarLinkRow,
  type SidebarRowDrag,
} from "../blocks/sidebar-link-row.tsx";
import { NewDashboardButton } from "../elements/new-dashboard-button.tsx";
import { SCOPE_ICON } from "../elements/scope-mark.tsx";
import { AddExistingDialog } from "./add-existing-dialog.tsx";
import { BoardMenuDialogs } from "./board-menu-dialogs.tsx";
import { hasSharingChoice, NewDashboardDialog } from "./new-dashboard-dialog.tsx";
import { SortableBoardRows, useBoardRowDrag } from "./sortable-board-rows.tsx";

/** One title in every product, never with a project name (the G13 title rule). */
const LABEL = "Dashboards";

export function ProductDashboardsSection({ product, allDashboards }: ProductDashboardsProps) {
  return <AreaDashboardsSection area={product} title={LABEL} allDashboards={allDashboards} />;
}

/**
 * One area's section: its heading and "+", then its rows. In Dashboards the rows are the boards
 * with no product, listed nowhere else, and New dashboard is the library's.
 */
export function AreaDashboardsSection({
  area,
  title,
  allDashboards,
}: {
  area: DashboardSidebarArea;
  title: string;
  allDashboards?: AllDashboardsLink | undefined;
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
  const [isShowingAll, setIsShowingAll] = useState(false);
  const [isNewDialogOpen, setIsNewDialogOpen] = useState(false);
  const [isAddExistingOpen, setIsAddExistingOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<LibraryBoard | undefined>();
  const { duplicateBoard } = useLibraryDuplicate();
  const link = useHeadingLink(allDashboards);
  if (!isLoaded) return <HeadingAlone title={title} link={link} />;
  const inView = host.project();
  const projectSlug = inView?.slug;
  const isDraftOpen =
    area !== "dashboards" &&
    projectSlug !== void 0 &&
    host.route().params.dashboardId === DRAFT_SEGMENT;
  // Made in a project, it belongs to that project, so never to another the member may create in.
  const storesHere = area !== "llm-ops" || !inView || store.storeProject?.id === inView.id;
  const product = area === "dashboards" ? null : area;
  // Coding agents keeps its boards in my own project, so its dialog asks what I may do there.
  const offersSharing = product === "me" || hasSharingChoice({ product, mayShare: store.mayShare });
  const mayCreate = !!store.storeProject && storesHere && offersSharing;
  // Dashboards' New dashboard is the library's, which makes one with no product.
  const openNewDialog = () =>
    area === "dashboards" ? host.navigate(NEW_DASHBOARD_PATH) : setIsNewDialogOpen(true);
  const removal = (board: LibraryBoard): SidebarRemoval | undefined =>
    section && product !== null
      ? { label: section.label, onRemove: () => removeFrom({ section, board }) }
      : void 0;

  return (
    <VStack as="section" aria-label={title} align="stretch" gap={0.5} width="full">
      <SidebarSectionHeading label={title} link={link}>
        {section && product !== null ? (
          <AddDashboardMenu
            onNewDashboard={mayCreate ? openNewDialog : void 0}
            onAddExisting={() => setIsAddExistingOpen(true)}
          />
        ) : (
          mayCreate && <NewDashboardButton onCreate={openNewDialog} />
        )}
      </SidebarSectionHeading>
      {isDraftOpen && (
        <RowList label="New dashboard">
          <DraftRow projectSlug={projectSlug} />
        </RowList>
      )}
      {!(isDraftOpen && boards.length === 0) && (
        <BoardRows
          boards={boards}
          label={title}
          openId={host.route().params.dashboardId}
          hrefOf={(board) => sidebarBoardPath({ area, board, inView })}
          pinsMyDashboard={area !== "dashboards"}
          isShowingAll={isShowingAll}
          onToggleShowAll={() => setIsShowingAll(!isShowingAll)}
          // A copy goes to the store project, so with none nothing is copied.
          onDuplicate={store.storeProject ? duplicateBoard : void 0}
          onDelete={setPendingDelete}
          onReorder={reorder}
          removal={removal}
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

function useHeadingLink(
  allDashboards: AllDashboardsLink | undefined,
): SidebarSectionHeadingLink | undefined {
  const host = useAnalyticsHost();
  return (
    allDashboards && {
      ...allDashboards,
      description: "All dashboards",
      onNavigate: (href) => host.navigate(href),
    }
  );
}

/**
 * The section while its list loads or after it failed: the heading where it opens the full page,
 * since the sidebar may have no other way there, else nothing.
 */
function HeadingAlone({
  title,
  link,
}: {
  title: string;
  link: SidebarSectionHeadingLink | undefined;
}) {
  return link ? <SidebarSectionHeading label={title} link={link} /> : null;
}

const removeFrom = ({ section, board }: { section: SectionSidebar; board: LibraryBoard }) =>
  section.placing.remove({ sidebar: section.sidebar, label: section.label, board });

/** The section's boards, the first few then "Show all N", or why there are none. */
function BoardRows({
  boards,
  label,
  openId,
  hrefOf,
  pinsMyDashboard,
  isShowingAll,
  onToggleShowAll,
  onDuplicate,
  onDelete,
  onReorder,
  removal,
}: {
  boards: readonly LibraryBoard[];
  label: string;
  openId: string | undefined;
  /** The board's address in this area, whose chrome it opens in. */
  hrefOf: (board: LibraryBoard) => string;
  /** In a product My dashboard stays first; Dashboards has none. */
  pinsMyDashboard: boolean;
  isShowingAll: boolean;
  onToggleShowAll: () => void;
  onDuplicate: ((board: LibraryBoard) => void) | undefined;
  onDelete: (board: LibraryBoard) => void;
  /** The movable boards' ids in their new order, after a drag; unset, no row moves. */
  onReorder: ((ids: readonly string[]) => void) | undefined;
  /** "Remove from <area>" on each row, where the area takes it. */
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
            onDuplicate: onDuplicate ? () => onDuplicate(board) : void 0,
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
              {isShowingAll ? "Show less" : `Show all ${boards.length}`}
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
  /** "Remove from <area>", out of the member's own sidebar. */
  area?: SidebarRemoval | undefined;
};

/** A board row the member may drag to another place in the section. */
function MovableBoardRow(props: BoardRowProps) {
  const drag = useBoardRowDrag({ id: props.board.id, name: props.board.name });
  return <BoardRow {...props} drag={drag} />;
}

/** Who sees a board, as its row's icon: a lock, the organization's building, or a plain board. */
const ROW_ICON: Readonly<Record<LibraryBoard["scope"], LucideIcon>> = {
  ...SCOPE_ICON,
  PROJECT: LayoutDashboard,
};

/**
 * A board as a link: its icon says who sees it, and in words its name and tooltip do. Its "⋮" menu
 * is the library's, with the same rules; Rename edits the name in place.
 */
function BoardRow({
  board,
  href,
  isOpen,
  onDuplicate,
  onDelete,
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
  const Icon = ROW_ICON[board.scope];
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
      icon={<Icon size={SIDEBAR_ROW_ICON_SIZE} />}
      sharing={sharingTitle(board)}
      isActive={isOpen}
      menu={<BoardMenu name={board.name} actions={{ ...actions, ...(area ? { area } : {}) }} />}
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

/** "Show all N" / "Show less". */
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
 * Where a board made in `product` is kept: the store project, but in Coding agents my own personal
 * one, else nowhere. Sharing is asked there too, since Coding agents has no Project scope.
 */
function keptIn({
  product,
  store,
  personal,
  mayShareIn,
}: {
  product: ProductDashboardsProps["product"];
  store: StoreProject;
  personal: PersonalProjectRead;
  mayShareIn: (projectId: string) => boolean;
}): { project?: DashboardProject | undefined; hold?: PersonalProjectHold } {
  if (product !== "me") return { project: store.storeProject };
  if (personal.kind !== "known") return { hold: personal };
  const mine = store.storeProjects.find(({ id }) => id === personal.projectId);
  return mine && mayShareIn(mine.id) ? { project: mine } : { hold: { kind: "none" } };
}

/**
 * The "+" opens the library's create dialog with the product fixed; Create stores the board and
 * opens it at this area's address (ADR-003, Revisions R4), so it stays in this area's chrome.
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
  const mayShareIn = (projectId: string) =>
    host.hasPermissionIn({ projectId, permission: "analytics:update" });
  const { project, hold } = keptIn({
    product,
    store,
    personal: creating.personalProject,
    mayShareIn,
  });
  if (!project && !hold) return null;
  const create = async (choices: NewBoardChoices) =>
    project !== void 0 && creating.createBoard({ ...choices, project, openIn: product });
  return (
    <NewDashboardDialog
      product={product}
      takenNames={namesInProduct({ boards: allBoards, product })}
      projectName={project?.name ?? ""}
      organizationName={organizationName}
      mayShare={project !== void 0 && mayShareIn(project.id)}
      hold={hold}
      isCreating={creating.isCreating}
      onCreate={create}
      onClose={onClose}
    />
  );
}
