/**
 * An area sidebar's Dashboards section (ADR-002, decision 8; ADR-003, Revisions R3): the
 * boards homed there, less the member's removals, plus their stars on it, in their own order.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { areaBoardPath } from "@langwatch/analytics-client";
import type { DashboardSidebarArea } from "@langwatch/dashboard-contract";

import { isOwnMyDashboard, type LibraryBoard, libraryBoardPath } from "./organization-library.ts";
import { isHomedOn, NO_SIDEBAR_PLACEMENTS, type SidebarPlacements } from "./sidebar-placements.ts";

/** Boards a sidebar section or library group shows before "Show N more". */
export const PRODUCT_BOARDS_SHOWN_MAX = 8;

/**
 * The section's rows: in Dashboards the stars, of my My dashboards only the project in view's;
 * elsewhere the area's homed boards for the project in view, plus additions, less removals. My
 * dashboard first where homed. Then `order`, homed boards by name, stars oldest first.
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
  /** The member's own stars on and removals from this sidebar, oldest star first. */
  placements?: SidebarPlacements;
}): readonly LibraryBoard[] {
  const removed = new Set(placements.removedIds);
  const starRank = new Map(placements.addedIds.map((id, index) => [id, index]));
  // Every project starts one My dashboard starred, so Dashboards lists only the one in view's;
  // with no project in view there is no other project, so it lists them all.
  const isOtherProjectsMyDashboard = (board: LibraryBoard) =>
    projectId !== void 0 && isOwnMyDashboard({ board, userId }) && board.project?.id !== projectId;
  const isStarredHere = (board: LibraryBoard) =>
    product === "dashboards"
      ? board.isStarred === true && !isOtherProjectsMyDashboard(board)
      : starRank.has(board.id);
  const isHomedHere = (board: LibraryBoard) =>
    product !== "dashboards" && isHomedOn({ board, product, projectId, userId });
  const listed = boards.filter(
    (board) =>
      libraryBoardPath(board) !== void 0 &&
      !removed.has(board.id) &&
      (isHomedHere(board) || isStarredHere(board)),
  );
  const place = new Map(order.map((id, index) => [id, index]));
  // Ordered boards, then homed ones, then stars in star order; a star the read lacks is newest.
  const rankOf = (board: LibraryBoard): readonly [number, number] => {
    const ordered = place.get(board.id);
    if (ordered !== void 0) return [0, ordered];
    if (isHomedHere(board) && !starRank.has(board.id)) return [1, 0];
    return [2, starRank.get(board.id) ?? Number.MAX_SAFE_INTEGER];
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

/** Who sees a board, as its row's icon says on hover. */
export function sharingTitle(board: Pick<LibraryBoard, "scope" | "project">): string {
  if (board.scope === "PRIVATE") return "Only you can see this";
  if (board.scope === "PROJECT" && board.project) return `Shared with ${board.project.name}`;
  return "Shared with the organization";
}
