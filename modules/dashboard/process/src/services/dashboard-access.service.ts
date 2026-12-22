import type { AuthzApi } from "@langwatch/authz-contract";
import {
  dashboardsListedFor,
  dashboardStanding,
  DashboardNotFoundError,
  DashboardReadOnlyHereError,
  homeProductIn,
  isAuthorlessKeyBoard,
  PERSONAL_PROJECT_HOME_PRODUCT,
  type DashboardHomeProduct,
  type DashboardPlace,
  type DashboardProject,
  type DashboardScope,
  type DashboardStanding,
  type DashboardViewer,
  type ScopedDashboard,
} from "@langwatch/dashboard-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type {
  BoardReach,
  BoardRecord,
  BoardRepository,
  BoardSummaryRecord,
} from "../repositories/board.repository.ts";

/** The `release_dashboards` rollout, resolved for one project. */
export interface DashboardsRollout {
  isDashboardsEnabled(input: { projectId: string }): Promise<boolean>;
}

/**
 * Who is reading, from which project; no viewer is a project credential. `apiKeyId` names a key
 * that names no person: it reads the Only me boards it made, and no other. A legacy key, naming
 * neither, reads no Only me board.
 */
type BoardReading = Readonly<{ projectId: string; viewer?: DashboardViewer; apiKeyId?: string }>;

/** What homing reads of a board: where it is stored and the home it was stored with. */
type HomedBoard = Readonly<{ projectId: string; homeProduct: DashboardHomeProduct }>;

/** A board the reader may open here, and how they stand to it. */
type ReadableBoard = Readonly<{
  board: BoardRecord;
  standing: Exclude<DashboardStanding, "none">;
}>;

/**
 * The scope rules applied to the Dashboards area's boards: who sees which board from which
 * project, and who may write it. A board the reader may not see answers exactly as one that does
 * not exist. Spec: dashboards-v2.feature AC171 to AC173.
 */
export class DashboardAccessService {
  #repository: BoardRepository;
  #projects: ProjectApi;
  #rollout: DashboardsRollout;
  #authz: Pick<AuthzApi, "canBatchByIds">;

  private constructor(options: {
    repository: BoardRepository;
    projects: ProjectApi;
    rollout: DashboardsRollout;
    authz: Pick<AuthzApi, "canBatchByIds">;
  }) {
    this.#repository = options.repository;
    this.#projects = options.projects;
    this.#rollout = options.rollout;
    this.#authz = options.authz;
  }

  static create(options: {
    repository: BoardRepository;
    projects: ProjectApi;
    rollout: DashboardsRollout;
    authz: Pick<AuthzApi, "canBatchByIds">;
  }): DashboardAccessService {
    return new DashboardAccessService(options);
  }

  /** Whether Dashboards is switched on for the project: where it is off, scope offers nothing. */
  isDashboardsEnabled({ projectId }: { projectId: string }): Promise<boolean> {
    return this.#rollout.isDashboardsEnabled({ projectId });
  }

  /**
   * The project a read is made from, with the organization whose shared boards it lists. A
   * project with Dashboards off has none, so another project's board is not there for it.
   */
  async placeOf({ projectId }: { projectId: string }): Promise<DashboardPlace> {
    const enabled = await this.isDashboardsEnabled({ projectId });
    return {
      projectId,
      organizationId: enabled ? await this.#projects.findOrganizationId(projectId) : void 0,
    };
  }

  /** The boards the reader's project lists: its own they may see, then the organization's. */
  async listBoards(
    input: BoardReading,
  ): Promise<{ home: BoardSummaryRecord[]; guests: BoardSummaryRecord[] }> {
    const { viewer, apiKeyId } = input;
    const place = await this.placeOf(input);
    const boards = await this.#repository.findBoards(await this.#reachOf(place));
    const viewersPlace = await this.#withOwnedKeyBoards({ place, boards, viewer });
    return dashboardsListedFor({ boards, viewer, apiKeyId, place: viewersPlace });
  }

  /** The board when the reader may open it here: at home, or as the organization's guest. */
  async findReadable(
    input: BoardReading & { dashboardId: string },
  ): Promise<ReadableBoard | undefined> {
    const atHome = await this.#findAtHome(input);
    if (atHome !== "elsewhere") return atHome;

    const place = await this.placeOf(input);
    const [board] = await this.#repository.findBoardsByIds({
      ...(await this.#reachOf(place)),
      dashboardIds: [input.dashboardId],
    });
    if (!board) return undefined;

    const { viewer, apiKeyId } = input;
    const standing = dashboardStanding({ board, viewer, apiKeyId, place });
    return standing === "none" ? undefined : { board, standing };
  }

  /**
   * Each board with the home it lives in: a personal project's in Coding agents, whatever home
   * it was stored with, so boards stored before that rule need no rewrite. Others keep theirs.
   */
  async homed<Board extends HomedBoard>(boards: readonly Board[]): Promise<Board[]> {
    const elsewhere = boards.filter((board) => board.homeProduct !== PERSONAL_PROJECT_HOME_PRODUCT);
    if (elsewhere.length === 0) return [...boards];
    const projectIds = [...new Set(elsewhere.map((board) => board.projectId))];
    const personal = await this.#personalOwners(projectIds);
    return boards.map((board) => ({
      ...board,
      homeProduct: homeProductIn({
        homeProduct: board.homeProduct,
        isPersonalProject: personal.has(board.projectId),
      }),
    }));
  }

  /** One board with the home it lives in, as `homed` reads a list. */
  async homedOne<Board extends HomedBoard>(board: Board): Promise<Board> {
    const [homed] = await this.homed([board]);
    return homed ?? board;
  }

  /** The member whose personal project this is; undefined for a project that is not one. */
  async findPersonalOwner({
    projectId,
  }: {
    projectId: string;
  }): Promise<{ ownerUserId: string | null } | undefined> {
    const personal = await this.#personalOwners([projectId]);
    return personal.has(projectId) ? { ownerUserId: personal.get(projectId) ?? null } : undefined;
  }

  /**
   * The project's own board, for a write. A board the reader may not see is not found; one the
   * organization shows here is refused as read-only, since they can plainly read it.
   */
  async getWritable(input: BoardReading & { dashboardId: string }): Promise<BoardRecord> {
    const found = await this.findReadable(input);
    if (!found) throw new DashboardNotFoundError({ projectId: input.projectId });
    if (found.standing === "guest") throw new DashboardReadOnlyHereError(input.projectId);
    return found.board;
  }

  /** Whether the project holds this board and the reader may not see it. */
  async isHidden(input: BoardReading & { dashboardId: string }): Promise<boolean> {
    return (await this.#findAtHome(input)) === undefined;
  }

  /** The project's own boards the reader may not see: Only me boards that are not theirs. */
  async findHiddenBoardIds(input: BoardReading): Promise<ReadonlySet<string>> {
    const { viewer, apiKeyId } = input;
    const boards = await this.#repository.findBoards({ projectId: input.projectId });
    const place = await this.#withOwnedKeyBoards({
      place: { projectId: input.projectId, organizationId: void 0 },
      boards,
      viewer,
    });
    const hidden = boards.filter(
      (board) => dashboardStanding({ board, viewer, apiKeyId, place }) === "none",
    );
    return new Set(hidden.map((board) => board.id));
  }

  /**
   * The projects of the organization that own these boards, as a list names them: only those
   * where the viewer holds `analytics:view`. A project credential is named none.
   */
  async findProjects({
    organizationId,
    projectIds,
    viewer,
    permission = "analytics:view",
    shouldSkipOthersPersonal = false,
  }: {
    organizationId: string | null;
    projectIds: string[];
    viewer?: DashboardViewer;
    /** What the viewer must hold there; reading, unless a caller names another. */
    permission?: "analytics:view" | "analytics:create";
    /** Leaves out personal projects the viewer does not own, as a place to store a board. */
    shouldSkipOthersPersonal?: boolean;
  }): Promise<DashboardProject[]> {
    if (projectIds.length === 0 || organizationId === null || !viewer) return [];
    const named = await this.#projects.listNamesByIds({ projectIds });
    const projects = shouldSkipOthersPersonal
      ? named.filter(({ isPersonal, ownerUserId }) => !isPersonal || ownerUserId === viewer.userId)
      : named;
    const decision = await this.#authz.canBatchByIds({
      principal: { type: "user", id: viewer.userId },
      permission,
      organizationId,
      teams: [],
      projects: projects.map(({ id, teamId }) => ({ projectId: id, teamId })),
    });
    return projects
      .filter(({ id }) => decision.projects.get(id) === true)
      .map(({ id, name, slug }) => ({ id, name, slug }));
  }

  /**
   * The stamp a board made by its author at a scope other than its default carries, as `setScope`
   * stamps it: the organization an Organization board carries, else none.
   */
  async getScopeStamp({
    projectId,
    scope,
  }: {
    projectId: string;
    scope: DashboardScope;
  }): Promise<{ organizationId: string | null }> {
    // Stamped as setScope stamps it: what lists the board in the organization's other projects.
    if (scope !== "ORGANIZATION") return { organizationId: null };
    return { organizationId: await this.#projects.getOrganizationId(projectId) };
  }

  /**
   * The projects of these boards that are the viewer's own personal project and hold an Only me
   * board a key naming nobody made: there the viewer reaches those boards as the owner. Asks the
   * project peer only when there are some: ownership decides nothing at a wider scope.
   */
  async findViewersKeyBoardProjects({
    boards,
    viewer,
  }: {
    boards: readonly ScopedDashboard[];
    viewer: DashboardViewer | undefined;
  }): Promise<ReadonlySet<string>> {
    if (viewer === undefined) return new Set();
    const keyBoards = boards.filter(
      (board) => board.scope === "PRIVATE" && isAuthorlessKeyBoard(board),
    );
    const projectIds = [...new Set(keyBoards.map((board) => board.projectId))];
    const personal = await this.#personalOwners(projectIds);
    const owned = [...personal].filter(([, ownerUserId]) => ownerUserId === viewer.userId);
    return new Set(owned.map(([projectId]) => projectId));
  }

  /** The place; `ownsKeyBoardsHere` if the viewer owns it and it holds an authorless key board. */
  async #withOwnedKeyBoards({
    place,
    boards,
    viewer,
  }: {
    place: DashboardPlace;
    boards: readonly ScopedDashboard[];
    viewer: DashboardViewer | undefined;
  }): Promise<DashboardPlace> {
    const atHome = boards.filter((board) => board.projectId === place.projectId);
    const own = await this.findViewersKeyBoardProjects({ boards: atHome, viewer });
    return { ...place, ownsKeyBoardsHere: own.has(place.projectId) };
  }

  /** The personal projects among these, each by the member who owns it. */
  async #personalOwners(projectIds: readonly string[]): Promise<Map<string, string | null>> {
    if (projectIds.length === 0) return new Map();
    const named = await this.#projects.listNamesByIds({ projectIds: [...projectIds] });
    const personal = named.filter(({ isPersonal }) => isPersonal);
    return new Map(personal.map(({ id, ownerUserId }) => [id, ownerUserId] as const));
  }

  /** The repository reach of a place: its organization's live projects' shared boards (AC188). */
  async #reachOf(place: DashboardPlace): Promise<BoardReach> {
    if (place.organizationId === undefined) return { projectId: place.projectId };
    const liveProjectIds = await this.#projects.findLiveNonGovernanceIdsByOrganization({
      organizationId: place.organizationId,
    });
    return {
      projectId: place.projectId,
      organization: { organizationId: place.organizationId, liveProjectIds },
    };
  }

  /** Read without asking the project peer: most reads and every write are of an own board. */
  async #findAtHome(
    input: BoardReading & { dashboardId: string },
  ): Promise<ReadableBoard | undefined | "elsewhere"> {
    const [board] = await this.#repository.findBoardsByIds({
      projectId: input.projectId,
      dashboardIds: [input.dashboardId],
    });
    if (!board) return "elsewhere";

    const { viewer, apiKeyId } = input;
    const place = await this.#withOwnedKeyBoards({
      place: { projectId: input.projectId, organizationId: void 0 },
      boards: [board],
      viewer,
    });
    const visible = dashboardStanding({ board, viewer, apiKeyId, place }) === "home";
    return visible ? { board, standing: "home" } : undefined;
  }
}
