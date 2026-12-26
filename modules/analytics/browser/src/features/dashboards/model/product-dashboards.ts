/**
 * An area sidebar's Dashboards section (ADR-002, decision 8; ADR-004): the boards made there, less
 * the member's removals, plus what they added, in their own order.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { areaBoardPath } from "@langwatch/analytics-client";
import type { DashboardSidebarArea } from "@langwatch/dashboard-contract";

import { isOwnMyDashboard, type LibraryBoard, libraryBoardPath } from "./organization-library.ts";
import { isHomedOn, NO_SIDEBAR_PLACEMENTS, type SidebarPlacements } from "./sidebar-placements.ts";

/** Boards a sidebar section shows before "Show all N". */
export const PRODUCT_BOARDS_SHOWN_MAX = 5;

/**
 * The section's rows: in Dashboards the boards with no product; elsewhere the area's own for the
 * project in view, plus the member's additions, less their removals, My dashboard first. Then
 * `order`, the area's own by name, additions oldest first.
 */
export function productSidebarBoards({
  boards,
  product,
  userId,
  projectId,
  order = [],
  placements = NO_SIDEBAR_PLACEMENTS,
}: {
  /** Every board the library lists; the area's own are picked here. */
  boards: readonly LibraryBoard[];
  product: DashboardSidebarArea;
  userId: string | undefined;
  /** The project in view, whose Project boards are the ones listed. */
  projectId: string | undefined;
  /** The member's own order of this section, as `boards.sidebarOrder` answers it. */
  order?: readonly string[];
  /** The member's own additions to and removals from this sidebar; Dashboards takes none. */
  placements?: SidebarPlacements;
}): readonly LibraryBoard[] {
  // A star was a placement in Dashboards; the stored ones no longer list a board there (ADR-004).
  const placed = product === "dashboards" ? NO_SIDEBAR_PLACEMENTS : placements;
  const removed = new Set(placed.removedIds);
  const addedRank = new Map(placed.addedIds.map((id, index) => [id, index]));
  const isHomedHere = (board: LibraryBoard) =>
    product === "dashboards"
      ? board.homeProduct === null
      : isHomedOn({ board, product, projectId, userId });
  const listed = boards.filter(
    (board) =>
      libraryBoardPath(board) !== void 0 &&
      !removed.has(board.id) &&
      (isHomedHere(board) || addedRank.has(board.id)),
  );
  const place = new Map(order.map((id, index) => [id, index]));
  // Ordered boards, then the area's own, then additions, oldest first.
  const rankOf = (board: LibraryBoard): readonly [number, number] => {
    const ordered = place.get(board.id);
    if (ordered !== void 0) return [0, ordered];
    const added = addedRank.get(board.id);
    return added === void 0 ? [1, 0] : [2, added];
  };
  const byRank = (a: LibraryBoard, b: LibraryBoard) => {
    const [groupA, atA] = rankOf(a);
    const [groupB, atB] = rankOf(b);
    return groupA - groupB || atA - atB || a.name.localeCompare(b.name);
  };
  const isPinned = (board: LibraryBoard) =>
    product !== "dashboards" && isOwnMyDashboard({ board, userId });
  const others = listed.filter((board) => !isPinned(board)).toSorted(byRank);
  return [...listed.filter(isPinned), ...others];
}

/**
 * The order to store once the member moved a board: the shown boards take the slots they held,
 * in their new order, and a shown board the stored order lacked goes last. An id the section does
 * not show (a Project board of another project) keeps its slot, so it never moves from here.
 */
export function nextSidebarOrder({
  stored,
  shown,
}: {
  stored: readonly string[];
  /** The section's movable boards' ids, in their new order. */
  shown: readonly string[];
}): string[] {
  const isShown = new Set(shown);
  const queue = [...shown];
  const kept = stored.flatMap((id) => {
    if (!isShown.has(id)) return [id];
    const next = queue.shift();
    return next === void 0 ? [] : [next];
  });
  return [...kept, ...queue];
}

/**
 * A sidebar row's address: its area's (ADR-003, Revisions R4). In LLM Ops the project in view's
 * address opens only its own boards and, as a guest, Organization boards; any other board, an
 * Only me or Project board of another project, opens at `/dashboards/<id>`.
 */
export function sidebarBoardPath({
  area,
  board,
  inView,
}: {
  area: DashboardSidebarArea;
  board: Pick<LibraryBoard, "id" | "scope" | "project">;
  /** The project in view, whose address an LLM Ops board it may open opens at. */
  inView: { id: string; slug: string } | undefined;
}): string {
  const opensInView =
    inView !== void 0 && (board.project?.id === inView.id || board.scope === "ORGANIZATION");
  const projectSlug = opensInView ? inView.slug : void 0;
  return areaBoardPath({ area, dashboardId: board.id, projectSlug });
}

/** Who sees a board, as its row's link and tooltip say. */
export function sharingTitle(board: Pick<LibraryBoard, "scope" | "project">): string {
  if (board.scope === "PRIVATE") return "Only you can see this";
  if (board.scope === "PROJECT" && board.project) return `Shared with ${board.project.name}`;
  return "Shared with the organization";
}
