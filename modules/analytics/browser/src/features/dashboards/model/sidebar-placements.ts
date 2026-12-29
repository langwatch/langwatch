/**
 * Star on, Add existing and Remove from <area> (ADR-003, Revisions R8): one placement, the
 * member's own, on any area's sidebar, and the Add existing table over the library's boards. Pure.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type {
  DashboardHomeProduct,
  DashboardProject,
  DashboardSidebar,
  DashboardSidebarArea,
  DashboardSidebarPlacements,
} from "@langwatch/dashboard-contract";

import type { AnalyticsScopeGraph } from "../../../model/analytics-personal-project.ts";
import {
  filterLibraryBoards,
  type LibrarySort,
  NO_LIBRARY_FILTERS,
  sortLibraryBoards,
} from "./library-filters.ts";
import {
  HOME_PRODUCT_LABELS,
  isOwnMyDashboard,
  type LibraryBoard,
  libraryRows,
} from "./organization-library.ts";

/** The member's additions to and removals from one sidebar, `addedIds` oldest first. */
export type SidebarPlacements = {
  readonly addedIds: readonly string[];
  readonly removedIds: readonly string[];
};

export const NO_SIDEBAR_PLACEMENTS: SidebarPlacements = { addedIds: [], removedIds: [] };

/** Every sidebar's placements, as `boards.sidebarPlacements` answers them for the organization. */
export type AllSidebarPlacements = DashboardSidebarPlacements;

export const NO_PLACEMENTS_ANYWHERE: AllSidebarPlacements = { sidebars: [] };

/** Whether two sidebars are the same one: the area, and in LLM Ops the project. */
export function isSameSidebar(a: DashboardSidebar, b: DashboardSidebar): boolean {
  if (a.area !== b.area) return false;
  return a.area !== "llm-ops" || (b.area === "llm-ops" && a.projectId === b.projectId);
}

/**
 * The sidebar an area's section is: LLM Ops is the project in view's, and with no project in
 * view it takes no placements.
 */
export function sidebarOf({
  area,
  projectId,
}: {
  area: DashboardSidebarArea;
  projectId: string | undefined;
}): DashboardSidebar | undefined {
  if (area !== "llm-ops") return { area };
  return projectId === void 0 ? void 0 : { area, projectId };
}

/** How the member's own sidebar of an area is named: a project by its name, else the area. */
export function sidebarLabel({
  sidebar,
  projectName,
}: {
  sidebar: DashboardSidebar;
  /** The name of the LLM Ops sidebar's project. */
  projectName: string | undefined;
}): string {
  if (sidebar.area === "dashboards") return "Dashboards";
  if (sidebar.area === "llm-ops") return projectName ?? HOME_PRODUCT_LABELS["llm-ops"];
  return HOME_PRODUCT_LABELS[sidebar.area];
}

/** One sidebar's placements out of every sidebar's; none stored is none. */
export function placementsOn({
  all,
  sidebar,
}: {
  all: AllSidebarPlacements;
  sidebar: DashboardSidebar;
}): SidebarPlacements {
  const found = all.sidebars.find((placing) => isSameSidebar(placing.sidebar, sidebar));
  return found ? { addedIds: found.addedIds, removedIds: found.removedIds } : NO_SIDEBAR_PLACEMENTS;
}

/** Every sidebar's placements once one sidebar's are `next`; the others stay as they were. */
export function withPlacementsOn({
  all,
  sidebar,
  next,
}: {
  all: AllSidebarPlacements;
  sidebar: DashboardSidebar;
  next: SidebarPlacements;
}): AllSidebarPlacements {
  const others = all.sidebars.filter((placing) => !isSameSidebar(placing.sidebar, sidebar));
  const placing = { sidebar, addedIds: [...next.addedIds], removedIds: [...next.removedIds] };
  return { sidebars: [...others, placing] };
}

/**
 * The placements once these boards are added (or removed): the last word on each wins, and an
 * addition goes after the others, as the newest star.
 */
export function placedOnSidebar({
  placements,
  dashboardIds,
  placement,
}: {
  placements: SidebarPlacements;
  dashboardIds: readonly string[];
  placement: "added" | "removed";
}): SidebarPlacements {
  const others = (ids: readonly string[]) => ids.filter((id) => !dashboardIds.includes(id));
  const addedIds = others(placements.addedIds);
  const removedIds = others(placements.removedIds);
  return placement === "added"
    ? { addedIds: [...addedIds, ...dashboardIds], removedIds }
    : { addedIds, removedIds: [...removedIds, ...dashboardIds] };
}

/** `current` with one board's placement as it was in `before`. */
export function restoredPlacement({
  current,
  before,
  dashboardId,
}: {
  current: SidebarPlacements;
  before: SidebarPlacements;
  dashboardId: string;
}): SidebarPlacements {
  const keep = (ids: readonly string[], was: readonly string[]) => [
    ...ids.filter((id) => id !== dashboardId),
    ...(was.includes(dashboardId) ? [dashboardId] : []),
  ];
  return {
    addedIds: keep(current.addedIds, before.addedIds),
    removedIds: keep(current.removedIds, before.removedIds),
  };
}

/**
 * Whether a board is in the member's own sidebar of an area: in Dashboards, its star; elsewhere
 * homed there (a Project board or own My dashboard only in its own project), less a removal, or
 * added.
 */
export function isOnSidebar({
  board,
  sidebar,
  placements,
  userId,
}: {
  board: LibraryBoard;
  sidebar: DashboardSidebar;
  placements: SidebarPlacements;
  userId: string | undefined;
}): boolean {
  if (sidebar.area === "dashboards") return board.isStarred === true;
  if (placements.removedIds.includes(board.id)) return false;
  if (placements.addedIds.includes(board.id)) return true;
  return isHomedOn({ board, product: sidebar.area, projectId: projectOf(sidebar), userId });
}

const projectOf = (sidebar: DashboardSidebar) =>
  sidebar.area === "llm-ops" ? sidebar.projectId : void 0;

/** Whether a board's shared home lists it in a product's sidebar for the project in view. */
export function isHomedOn({
  board,
  product,
  projectId,
  userId,
}: {
  board: LibraryBoard;
  product: DashboardHomeProduct;
  projectId: string | undefined;
  userId: string | undefined;
}): boolean {
  const listsOnlyInItsProject = board.scope === "PROJECT" || isOwnMyDashboard({ board, userId });
  return (
    board.homeProduct === product && (!listsOnlyInItsProject || board.project?.id === projectId)
  );
}

/**
 * One area "Star on…" offers: its key, how it is named, and the sidebar it places on.
 * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
 */
export type StarOnArea = { key: string; label: string; sidebar: DashboardSidebar };

/**
 * What "Star on…" lists: Dashboards, Coding agents, the Governance and Gateway the member may
 * open, then by name the board's own project, the one in view and any it is already starred on.
 * @deprecated No screen stars a board any more: it lists where it was made (ADR-004).
 */
export function starOnAreas({
  board,
  inView,
  starredOn,
  isPersonal,
  mayOpen,
}: {
  board: Pick<LibraryBoard, "project">;
  /** The project in view, if any. */
  inView: DashboardProject | undefined;
  /** The projects whose LLM Ops sidebar the member added this board to, so it can be unticked. */
  starredOn: readonly DashboardProject[];
  /** Whether a project is a personal one, mine or another member's; none is ever offered. */
  isPersonal: (projectId: string) => boolean;
  mayOpen: (area: "gateway" | "governance") => boolean;
}): StarOnArea[] {
  const projects = new Map<string, DashboardProject>();
  const offered = [board.project, inView, ...starredOn].filter(
    (project) => project !== null && project !== void 0,
  );
  for (const project of offered) {
    if (!isPersonal(project.id)) projects.set(project.id, project);
  }
  const products: StarOnArea[] = [
    { key: "dashboards", label: "Dashboards", sidebar: { area: "dashboards" } },
    { key: "me", label: HOME_PRODUCT_LABELS.me, sidebar: { area: "me" } },
    ...(["governance", "gateway"] as const)
      .filter((area) => mayOpen(area))
      .map((area) => ({ key: area, label: HOME_PRODUCT_LABELS[area], sidebar: { area } })),
  ];
  const inProjects = [...projects.values()]
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((project) => ({
      key: `project:${project.id}`,
      label: project.name,
      sidebar: { area: "llm-ops" as const, projectId: project.id },
    }));
  return [...products, ...inProjects];
}

/** A project as the dashboards name it, from any richer record of it. */
export function dashboardProjectOf({ id, slug, name }: DashboardProject): DashboardProject {
  return { id, slug, name };
}

/** The ids of the projects whose LLM Ops sidebar the member added the board to. */
export function starredOnProjectIds({
  boardId,
  all,
}: {
  boardId: string;
  all: AllSidebarPlacements;
}): string[] {
  return all.sidebars.flatMap(({ sidebar, addedIds }) =>
    sidebar.area === "llm-ops" && addedIds.includes(boardId) ? [sidebar.projectId] : [],
  );
}

/**
 * The projects "Star on…" lists by id. The scope graph names every project the member may open,
 * a superset of the projects the server accepts a star on; a project it no longer names is not
 * listed, even one kept since the menu opened.
 */
export function starredOnProjects({
  ids,
  graph,
}: {
  ids: readonly string[];
  graph: AnalyticsScopeGraph;
}): DashboardProject[] {
  const projects = new Map(
    graph
      .flatMap(({ teams }) => teams.flatMap((team) => team.projects))
      .map((project) => [project.id, project]),
  );
  return ids.flatMap((id) => {
    const found = projects.get(id);
    return found ? [dashboardProjectOf(found)] : [];
  });
}

/** Rows the Add existing table shows a page at a time. */
export const ADD_EXISTING_PAGE_SIZE = 10;

/** One row of the Add existing table: the board, and whether the sidebar already lists it. */
export type AddExistingRow = { readonly board: LibraryBoard; readonly isHere: boolean };

/**
 * One page of the Add existing table: every board in the library's order, narrowed by the search
 * over the whole list, then by a pressed header, a page at a time. A page past the end shows the
 * last one.
 */
export function addExistingPage({
  boards,
  hereIds,
  search,
  sort,
  page,
  onlyProjectId,
  onlyInAProject = false,
}: {
  boards: readonly LibraryBoard[];
  /** The boards the sidebar lists now, which say "Already here". */
  hereIds: readonly string[];
  search: string;
  sort: LibrarySort | undefined;
  page: number;
  /** In a project's sidebar, only that project's boards are offered (ADR-003, Revisions R6). */
  onlyProjectId?: string | undefined;
  /**
   * Leaves out a board in no project I read, which the server refuses to star.
   * @deprecated Only the Dashboards sidebar's stars asked it (ADR-004).
   */
  onlyInAProject?: boolean | undefined;
}): {
  rows: AddExistingRow[];
  page: number;
  pageCount: number;
  rangeLabel: string;
  pageLabel: string;
} {
  const offered = boards.filter(
    ({ project, homeProduct }) =>
      // One with no product lists only under Dashboards (ADR-004).
      homeProduct !== null &&
      (onlyProjectId === void 0 || project?.id === onlyProjectId) &&
      (!onlyInAProject || project !== null),
  );
  const found = filterLibraryBoards({
    boards: libraryRows({ boards: offered }),
    filters: { ...NO_LIBRARY_FILTERS, search },
    userId: void 0,
  });
  const ordered = sortLibraryBoards({ boards: found, sort });
  const total = ordered.length;
  const pageCount = Math.max(1, Math.ceil(total / ADD_EXISTING_PAGE_SIZE));
  const shown = Math.min(Math.max(1, page), pageCount);
  const start = (shown - 1) * ADD_EXISTING_PAGE_SIZE;
  const here = new Set(hereIds);
  const rows = ordered
    .slice(start, start + ADD_EXISTING_PAGE_SIZE)
    .map((board) => ({ board, isHere: here.has(board.id) }));
  const noun = total === 1 ? "dashboard" : "dashboards";
  const rangeLabel =
    total === 0 ? `0 ${noun}` : `${start + 1} to ${start + rows.length} of ${total} ${noun}`;
  return { rows, page: shown, pageCount, rangeLabel, pageLabel: `Page ${shown} of ${pageCount}` };
}
