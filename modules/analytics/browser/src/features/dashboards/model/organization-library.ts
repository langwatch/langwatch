/**
 * The organization's Dashboards library at `/dashboards` (ADR-002): every board the member can
 * see, grouped by the product that lists it. Pure, so the screen and its tests read one rule.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import {
  type DashboardHomeProduct,
  type DashboardProduct,
  type DashboardProject,
  type DashboardScope,
  isMyDashboardOf,
} from "@langwatch/dashboard-contract";

import { organizationBoardPath, untitledBoardName } from "./boards.ts";

/** What the library's header says it is. */
export const LIBRARY_HEADER = {
  title: "Dashboards",
  hint: "Every dashboard you can see, by product.",
} as const;

/** One board as the library lists it, from `boards.listInOrganization`. */
export type LibraryBoard = {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly createdById: string | null;
  /** Set to the reader's id on their own My dashboard; absent from an older server. */
  readonly myDashboardOfUserId?: string | null;
  /** The author's display name; null when unknown. */
  readonly ownerName: string | null;
  readonly scope: DashboardScope;
  /** The product it was made in, whose sidebar lists it; null, only Dashboards does. */
  readonly homeProduct: DashboardProduct;
  /** The owning project, named only where the member may read it. */
  readonly project: DashboardProject | null;
  /** Where the board opens; null when no project the member reads can show it. */
  readonly openProject: DashboardProject | null;
  /** ISO 8601 off the wire, so it sorts as text. */
  readonly updatedAt: string;
  /**
   * Whether the member starred it; absent reads as not.
   * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
   */
  readonly isStarred?: boolean;
};

/** The fields a row reads off the list's answer, which carries more. */
export function libraryBoardOf({
  id,
  name,
  description,
  createdById,
  myDashboardOfUserId,
  ownerName,
  scope,
  homeProduct,
  project,
  openProject,
  updatedAt,
  isStarred,
}: LibraryBoard): LibraryBoard {
  return {
    id,
    name,
    description,
    createdById,
    myDashboardOfUserId,
    ownerName,
    scope,
    homeProduct,
    project,
    openProject,
    updatedAt,
    isStarred,
  };
}

/** Each home product as the rest of the app names it. */
export const HOME_PRODUCT_LABELS: Readonly<Record<DashboardHomeProduct, string>> = {
  "llm-ops": "LLM Ops",
  me: "Coding agents",
  gateway: "Gateway",
  governance: "Governance",
};

/** The Product column's word for a board; blank on one that has none. */
export function productLabel(product: DashboardProduct): string {
  return product === null ? "" : HOME_PRODUCT_LABELS[product];
}

/** Boards with no project named first, then by project name, then by board name. */
export function byPlace(a: LibraryBoard, b: LibraryBoard): number {
  const projectOf = (board: LibraryBoard) => board.project?.name ?? "";
  return projectOf(a).localeCompare(projectOf(b)) || a.name.localeCompare(b.name);
}

/** The library's product order: the prototype's rail (its `PRODUCTS`, lib/nav/spaces.ts). */
export const LIBRARY_PRODUCT_ORDER: readonly DashboardHomeProduct[] = [
  "me",
  "llm-ops",
  "gateway",
  "governance",
];

/**
 * The library's rows before a header is pressed: those with no product by name, which only this
 * area lists, then by product in rail order and by place.
 */
export function libraryRows({ boards }: { boards: readonly LibraryBoard[] }): LibraryBoard[] {
  const rank = ({ homeProduct }: LibraryBoard) =>
    homeProduct === null ? -1 : LIBRARY_PRODUCT_ORDER.indexOf(homeProduct);
  // The project that stores a board with no product is not where it belongs, so it never sorts it.
  const byRow = (a: LibraryBoard, b: LibraryBoard) =>
    a.homeProduct === null ? a.name.localeCompare(b.name) : byPlace(a, b);
  return boards.toSorted((a, b) => rank(a) - rank(b) || byRow(a, b));
}

/** The names boards in `product` (null: in none) already have; a new one is numbered past them. */
export function namesInProduct({
  boards,
  product,
}: {
  boards: readonly LibraryBoard[];
  product: DashboardProduct;
}): string[] {
  return boards.filter((board) => board.homeProduct === product).map((board) => board.name);
}

/** Who sees a new board unless the member picks: a project's team, only me, or everyone. */
const DEFAULT_SCOPE_BY_PRODUCT: Readonly<Record<DashboardHomeProduct, DashboardScope>> = {
  "llm-ops": "PROJECT",
  me: "PRIVATE",
  gateway: "ORGANIZATION",
  governance: "ORGANIZATION",
};

/** The same, and only me where the board belongs to no product. */
export function defaultScopeIn(product: DashboardProduct): DashboardScope {
  return product === null ? "PRIVATE" : DEFAULT_SCOPE_BY_PRODUCT[product];
}

/** Who sees a board, as its row says it: the project, "Organization" or "Only me". */
export function whoSees(board: Pick<LibraryBoard, "scope" | "project">): string {
  if (board.scope === "PRIVATE") return "Only me";
  if (board.scope === "PROJECT" && board.project) return board.project.name;
  return "Organization";
}

/** The board's owner as its row names it: "You" for the member's own, else the author's name. */
export function ownerLabel({
  board,
  userId,
}: {
  board: Pick<LibraryBoard, "createdById" | "ownerName">;
  userId: string | undefined;
}): string | undefined {
  if (userId !== void 0 && board.createdById === userId) return "You";
  return board.ownerName ?? void 0;
}

/**
 * Where the board opens: the organization's address, whatever its scope (ADR-002, decision 4);
 * nowhere when no project the member reads shows it.
 */
export function libraryBoardPath(board: LibraryBoard): string | undefined {
  if (!board.openProject) return void 0;
  return organizationBoardPath({ dashboardId: board.id });
}

type MyDashboardFields = Pick<LibraryBoard, "name" | "createdById" | "myDashboardOfUserId"> & {
  readonly homeProduct?: DashboardProduct;
};

/** The member's own My dashboard, which is never deleted. */
export function isOwnMyDashboard({
  board,
  userId,
}: {
  board: MyDashboardFields;
  userId: string | undefined;
}): boolean {
  return isMyDashboardOf({ board, userId });
}

/**
 * Whether a board may be renamed, wherever Rename is offered (a library row, a sidebar row, the
 * board's title): by the member's edit grant in the project that owns it. My dashboard too, once
 * it is marked theirs: before that, a new name would make it an ordinary board (AC163).
 */
export function mayRenameBoard({
  board,
  userId,
  mayEditInOwner,
}: {
  board: MyDashboardFields;
  userId: string | undefined;
  /** `analytics:update` in the project that owns the board. */
  mayEditInOwner: boolean;
}): boolean {
  const isUnmarkedMyDashboard =
    isOwnMyDashboard({ board, userId }) && board.myDashboardOfUserId !== userId;
  return mayEditInOwner && !isUnmarkedMyDashboard;
}

/**
 * The member's star on a board, and the toggle.
 * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
 */
export type SidebarStarring = { isStarred: boolean; onToggle: () => void };

/** Taking a board out of the member's own sidebar of one area; `label` names the area. */
export type SidebarRemoval = { label: string; onRemove: () => void };

/** "Move to product…": `onMove` where the member may move it, else why not, shown disabled. */
export type BoardMenuMove = { onMove: () => void } | { refusal: string };

/** What a board's "⋮" menu offers; an entry left out is not shown. */
export type BoardMenuActions = {
  onRename?: () => void;
  move?: BoardMenuMove;
  onDuplicate?: () => void;
  /** "Duplicate to edit" on a board the member cannot edit. */
  duplicateLabel?: string;
  /**
   * "Add to sidebar" or "Remove from sidebar": the member's star (ADR-003).
   * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
   */
  sidebar?: SidebarStarring;
  /** "Remove from <area>": out of the member's own sidebar of that area (ADR-003). */
  area?: SidebarRemoval;
  /** `onDelete` is absent for My dashboard, whose Delete shows disabled. */
  remove?: { onDelete?: () => void };
};

/** What each menu entry does when chosen. */
export type BoardMenuHandlers = {
  rename: () => void;
  /** Unset where the opener offers no move (the area sidebars). */
  move: (() => void) | undefined;
  /** Unset where there is no store project to copy into. */
  duplicate: (() => void) | undefined;
  delete: () => void;
};

/** Why a board the member may only view offers no move. */
const VIEW_ONLY_MOVE_REFUSAL = "You can view this dashboard but not change it.";

/**
 * A board's menu, in the library and the area sidebars, from the member's grants in the project
 * that owns it. My dashboard shows Delete disabled, and one the member cannot edit Move disabled;
 * one that opens nowhere cannot be copied, and one with no product offers no Move (ADR-004).
 */
export function boardMenuActions({
  board,
  userId,
  mayEditInOwner,
  mayDeleteInOwner,
  on,
}: {
  board: LibraryBoard;
  userId: string | undefined;
  /** `analytics:update` in the project that owns the board. */
  mayEditInOwner: boolean;
  /** `analytics:delete` in the project that owns the board. */
  mayDeleteInOwner: boolean;
  on: BoardMenuHandlers;
}): BoardMenuActions {
  const duplicate = board.openProject !== null ? on.duplicate : void 0;
  const duplicateLabel = mayEditInOwner ? "Duplicate" : "Duplicate to edit";
  const remove = isOwnMyDashboard({ board, userId }) ? {} : { onDelete: on.delete };
  const onMove = board.homeProduct === null ? void 0 : on.move;
  const move = onMove && (mayEditInOwner ? { onMove } : { refusal: VIEW_ONLY_MOVE_REFUSAL });
  return {
    ...(mayRenameBoard({ board, userId, mayEditInOwner }) ? { onRename: on.rename } : {}),
    ...(move ? { move } : {}),
    ...(duplicate ? { onDuplicate: duplicate, duplicateLabel } : {}),
    ...(mayDeleteInOwner ? { remove } : {}),
  };
}

/** The first "Untitled dashboard N" no board in `taken` has, as a new draft is named. */
export function firstUntitledName(taken: readonly string[]): string {
  return untitledBoardName({ takenNames: taken });
}
