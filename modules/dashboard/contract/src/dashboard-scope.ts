/**
 * Every rule that follows from a board's scope: who sees it from where, who may write it, who
 * may change the scope and what a change costs other people. Pure, so the server refuses with
 * the same rules the browser offers controls with. Spec: dashboards-v2.feature AC170 to AC189.
 */
import {
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  DEFAULT_DASHBOARD_SCOPE,
  MY_DASHBOARD_NAME,
  type Dashboard,
  type DashboardHomeProduct,
  type DashboardScope,
  type DashboardViewer,
} from "./dashboard.ts";

/**
 * What the rules read of a board. `madeByKey` says a key naming nobody made it, which the browser
 * is told too; only the server knows which key, `createdByApiKeyId`.
 */
export type ScopedDashboard = Pick<
  Dashboard,
  "scope" | "projectId" | "organizationId" | "createdById"
> &
  Readonly<{ createdByApiKeyId?: string | null; madeByKey?: boolean }>;

/**
 * Where a board is read from: the project in the address, its organization when known, and
 * whether that project is the reader's own personal project.
 */
export type DashboardPlace = Readonly<{
  projectId: string;
  organizationId: string | undefined;
  isViewersPersonalProject?: boolean;
}>;

/**
 * The reader and where they stand; no viewer is a project credential, which reads no Only me
 * board. `apiKeyId` names a key that names no person: it reads only the Only me boards it made.
 * A legacy key has no id, so it reads none.
 */
type Reading = Readonly<{
  viewer: DashboardViewer | undefined;
  place: DashboardPlace;
  apiKeyId?: string | undefined;
}>;

/**
 * How a reader stands to a board: "home" in the project that owns it, a "guest" where an
 * Organization board is shown in another project of its organization, or "none".
 */
export type DashboardStanding = "home" | "guest" | "none";

/**
 * The scope a new board starts at: Project, and Only me for a member's own My dashboard or for
 * any board in a personal project, where Project would mean the same one person.
 */
export function newDashboardScope({
  name,
  createdById,
  isPersonalProject = false,
}: {
  name: string;
  createdById: string | undefined;
  isPersonalProject?: boolean;
}): DashboardScope {
  const ownMyDashboard = name === MY_DASHBOARD_NAME && createdById !== undefined;
  return ownMyDashboard || isPersonalProject ? "PRIVATE" : DEFAULT_DASHBOARD_SCOPE;
}

/** The product a personal project's boards live in: its one member works in Coding agents. */
export const PERSONAL_PROJECT_HOME_PRODUCT: DashboardHomeProduct = "me";

/**
 * Where a board is homed, given where it is stored: a personal project's board is always a
 * Coding agents board, whatever home it was made or stored with; any other keeps its own.
 */
export function homeProductIn({
  homeProduct,
  isPersonalProject,
}: {
  homeProduct: DashboardHomeProduct;
  isPersonalProject: boolean;
}): DashboardHomeProduct {
  return isPersonalProject ? PERSONAL_PROJECT_HOME_PRODUCT : homeProduct;
}

/**
 * A board with no recorded author has none: a project credential never is one, even of a board
 * it made; `isMadeByKey` says that.
 */
export function isDashboardAuthor({
  board,
  viewer,
}: {
  board: Pick<Dashboard, "createdById">;
  viewer: DashboardViewer | undefined;
}): boolean {
  return viewer !== undefined && board.createdById !== null && board.createdById === viewer.userId;
}

/** Whether this key, naming no person, made the board: none is when no key is named. */
export function isMadeByKey({
  board,
  apiKeyId,
}: {
  board: Pick<ScopedDashboard, "createdByApiKeyId">;
  apiKeyId: string | undefined;
}): boolean {
  return apiKeyId !== undefined && board.createdByApiKeyId === apiKeyId;
}

/** Whether a key naming nobody made the board: then it names no author. */
export function isKeyMadeBoard(board: Pick<ScopedDashboard, "createdById" | "madeByKey">): boolean {
  return board.createdById === null && board.madeByKey === true;
}

/**
 * Whether the viewer owns the personal project a key-made board is stored in. They reach it as
 * that project's owner, never as its author, so they never change who sees it.
 */
function isKeyBoardsProjectOwner({
  board,
  viewer,
  place,
}: Omit<Reading, "apiKeyId"> & { board: ScopedDashboard }): boolean {
  return (
    viewer !== undefined &&
    board.projectId === place.projectId &&
    place.isViewersPersonalProject === true &&
    isKeyMadeBoard(board)
  );
}

export function dashboardStanding({
  board,
  viewer,
  place,
  apiKeyId,
}: Reading & { board: ScopedDashboard }): DashboardStanding {
  if (board.projectId === place.projectId) {
    const isOwn =
      isDashboardAuthor({ board, viewer }) ||
      isMadeByKey({ board, apiKeyId }) ||
      isKeyBoardsProjectOwner({ board, viewer, place });
    return board.scope === "PRIVATE" && !isOwn ? "none" : "home";
  }

  const shared =
    board.scope === "ORGANIZATION" &&
    board.organizationId !== null &&
    board.organizationId === place.organizationId;
  return shared ? "guest" : "none";
}

/**
 * The boards a reader's Dashboards lists in one project: the project's own they may see, then
 * the organization's from other projects.
 */
export function dashboardsListedFor<Board extends ScopedDashboard>({
  boards,
  viewer,
  place,
  apiKeyId,
}: Reading & { boards: readonly Board[] }): { home: Board[]; guests: Board[] } {
  const standing = (board: Board) => dashboardStanding({ board, viewer, place, apiKeyId });
  return {
    home: boards.filter((board) => standing(board) === "home"),
    guests: boards.filter((board) => standing(board) === "guest"),
  };
}

/** Why a reader cannot change a board's scope; "none" when they can. */
export type DashboardScopeLock = "none" | "guest" | "not-author" | "no-permission";

/**
 * Who sees a board is its author's call alone, made in the project that owns it. `mayEdit` is
 * the analytics edit permission, which the door asks; a project administrator gets no more.
 */
export function dashboardScopeLock({
  board,
  viewer,
  place,
  mayEdit,
}: Reading & { board: ScopedDashboard; mayEdit: boolean }): DashboardScopeLock {
  if (dashboardStanding({ board, viewer, place }) !== "home") return "guest";
  if (!isDashboardAuthor({ board, viewer })) return "not-author";
  return mayEdit ? "none" : "no-permission";
}

/** Who stops seeing a board when its scope goes from one level to another. */
export function dashboardScopeLoss({ from, to }: { from: DashboardScope; to: DashboardScope }): {
  teammates: boolean;
  otherProjects: boolean;
} {
  return {
    teammates: from !== "PRIVATE" && to === "PRIVATE",
    otherProjects: from === "ORGANIZATION" && to !== "ORGANIZATION",
  };
}

/**
 * Whether a change of scope asks first: only when someone loses the board. Leaving the
 * organization always does; Project to Only me does when somebody else starred it.
 */
export function dashboardScopeChangeAsksFirst({
  from,
  to,
  otherStars,
}: {
  from: DashboardScope;
  to: DashboardScope;
  otherStars: number;
}): boolean {
  const loss = dashboardScopeLoss({ from, to });
  if (loss.otherProjects) return true;
  return loss.teammates && otherStars > 0;
}

/** Whether a board homed in `homeProduct` may be at `scope`: Project only in LLM Ops (ADR-002). */
export function homeAllowsScope({
  homeProduct,
  scope,
}: {
  homeProduct: DashboardHomeProduct;
  scope: DashboardScope;
}): boolean {
  return scope !== "PROJECT" || homeProduct === DEFAULT_DASHBOARD_HOME_PRODUCT;
}

/**
 * Who sees a board once it moves to `homeProduct`, or "author-only" when this reader may not
 * move it there. A Project board leaving LLM Ops loses its project, which only its author may
 * settle: it becomes Only me (ADR-002, decision 8). Every other scope is kept.
 */
export function dashboardScopeAfterMove({
  board,
  viewer,
  homeProduct,
}: {
  board: Pick<Dashboard, "scope" | "createdById">;
  viewer: DashboardViewer | undefined;
  homeProduct: DashboardHomeProduct;
}): DashboardScope | "author-only" {
  if (homeAllowsScope({ homeProduct, scope: board.scope })) return board.scope;
  return isDashboardAuthor({ board, viewer }) ? "PRIVATE" : "author-only";
}
