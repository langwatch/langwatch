import {
  DASHBOARD_KSUID_RESOURCE,
  dashboardCreateInputSchema,
  dashboardDataFromSchema,
  dashboardDetailsUpdateSchema,
  DashboardHomeNeedsOrgScopeError,
  dashboardHomeProductSchema,
  dashboardIconSchema,
  dashboardIdSchema,
  DashboardNotFoundError,
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  homeAllowsScope,
  MY_DASHBOARD_NAME,
  newDashboardScope,
  projectIdSchema,
  type Board,
  type DashboardDataFrom,
  type DashboardHomeProduct,
  type DashboardIcon,
  type DashboardScope,
  type BoardSummary,
  type DashboardViewer,
} from "@langwatch/dashboard-contract";
import { generate } from "@langwatch/ksuid";

import type { BoardRepository } from "../repositories/board.repository.ts";
import type { DashboardAccessService } from "./dashboard-access.service.ts";
import type { DashboardDataFromService } from "./dashboard-data-from.service.ts";

type BoardRef = Readonly<{ projectId: string; dashboardId: string; viewer?: DashboardViewer }>;

/** What the service is made of; `dataFrom` holds the rule for the source a new board may read. */
type BoardServiceOptions = Readonly<{
  repository: BoardRepository;
  access: DashboardAccessService;
  dataFrom: Pick<DashboardDataFromService, "assertMayPick">;
}>;

/**
 * The Dashboards area's boards (DashboardsV2): listing, opening, making, editing and deleting
 * them. Who sees a board is its scope's to say, through the access service; the Analytics
 * Reports boards are DashboardService's. Spec: dashboards-v2.feature AC170 to AC173, AC199.
 */
export class BoardService {
  #repository: BoardRepository;
  #access: DashboardAccessService;
  #dataFrom: BoardServiceOptions["dataFrom"];

  private constructor(options: BoardServiceOptions) {
    this.#repository = options.repository;
    this.#access = options.access;
    this.#dataFrom = options.dataFrom;
  }

  static create(options: BoardServiceOptions): BoardService {
    return new BoardService(options);
  }

  /** The boards the viewer may see here; `includeOrganization` adds the organization's. */
  async findBoards(input: {
    projectId: string;
    viewer?: DashboardViewer;
    includeOrganization?: boolean;
  }): Promise<BoardSummary[]> {
    const projectId = projectIdSchema.parse(input.projectId);
    const listed = await this.#access.listBoards({ projectId, viewer: input.viewer });
    const guests = input.includeOrganization === true ? listed.guests : [];
    const sharedProjectIds = [...new Set(guests.map((board) => board.projectId))];
    // Every guest is a board of the reader's own organization.
    const organizationId = guests[0]?.organizationId ?? null;

    const dataFromProjectIds = [...listed.home, ...guests].flatMap(({ dataFrom }) =>
      dataFrom?.kind === "project" ? [dataFrom.projectId] : [],
    );

    const [starred, owners, aggregateNames] = await Promise.all([
      this.#starredIds({ projectId, viewer: input.viewer, sharedProjectIds }),
      this.#access.findProjects({
        organizationId,
        projectIds: sharedProjectIds,
        viewer: input.viewer,
      }),
      this.#access.findAggregateNames({
        projectIds: [...new Set(dataFromProjectIds)],
        viewer: input.viewer,
      }),
    ]);
    const ownerById = new Map(owners.map((owner) => [owner.id, owner]));

    return [...listed.home, ...guests].map((board) => ({
      ...board,
      dataFromAggregateName:
        board.dataFrom?.kind === "project"
          ? aggregateNames.get(board.dataFrom.projectId)
          : undefined,
      isStarred: starred.has(board.id),
      ownerProject: board.projectId === projectId ? null : (ownerById.get(board.projectId) ?? null),
    }));
  }

  /** The board the viewer may open here, at home or as the organization's guest. */
  async getBoard(input: BoardRef): Promise<Board> {
    const ref = boardRef(input);
    const found = await this.#access.findReadable({ ...ref, viewer: input.viewer });
    if (!found) throw new DashboardNotFoundError({ projectId: ref.projectId });
    return found.board;
  }

  /**
   * A new board, at Project in LLM Ops unless named; starred when asked (ADR-003, decision 6) or
   * when it is its maker's My dashboard (AC160b, AC170). The app refuses it where Dashboards is off
   * (AC189). Project outside LLM Ops, or a Data from its maker may not pick, is refused unwritten.
   */
  async createBoard(input: {
    projectId: string;
    name: string;
    createdById?: string;
    scope?: DashboardScope;
    homeProduct?: DashboardHomeProduct;
    icon?: DashboardIcon;
    starred?: boolean;
    dataFrom?: DashboardDataFrom;
  }): Promise<Board> {
    const {
      createdById,
      scope: asked,
      homeProduct: home,
      icon,
      starred = false,
      dataFrom: picked,
      ...fields
    } = input;
    const parsed = dashboardCreateInputSchema.parse(fields);
    const dataFrom = dashboardDataFromSchema.optional().parse(picked);
    const homeProduct = dashboardHomeProductSchema.parse(home ?? DEFAULT_DASHBOARD_HOME_PRODUCT);
    const fallback = newDashboardScope({ name: parsed.name, createdById });
    const scope = asked ?? fallback;
    if (!homeAllowsScope({ homeProduct, scope })) {
      throw new DashboardHomeNeedsOrgScopeError(homeProduct);
    }
    // Checked before the write, so a refused scope or Data from leaves no board behind.
    const { organizationId } =
      scope === fallback
        ? { organizationId: null }
        : await this.#access.getScopeStamp({ projectId: parsed.projectId, createdById, scope });
    if (dataFrom !== undefined) {
      const viewer = createdById === undefined ? undefined : { userId: createdById };
      await this.#dataFrom.assertMayPick({ projectId: parsed.projectId, dataFrom, viewer });
    }

    const myDashboardOfUserId = await this.#newMyDashboardOwner({
      projectId: parsed.projectId,
      name: parsed.name,
      createdById,
    });
    const board = await this.#repository.createBoard({
      id: generate(DASHBOARD_KSUID_RESOURCE).toString(),
      projectId: parsed.projectId,
      name: parsed.name,
      createdById: createdById ?? null,
      scope,
      homeProduct,
      icon: icon === undefined ? null : dashboardIconSchema.parse(icon),
      organizationId,
      myDashboardOfUserId,
      ...(dataFrom === undefined ? {} : { dataFrom }),
    });
    // Stored as an ordinary star, so unstarring it later removes it for good.
    if (createdById !== undefined && (starred || parsed.name === MY_DASHBOARD_NAME)) {
      await this.#repository.addStar({
        projectId: parsed.projectId,
        userId: createdById,
        star: { kind: "board", dashboardId: board.id },
      });
    }
    return board;
  }

  /** The board's name, description and icon; an absent field is left as it is. */
  async updateBoard(
    input: BoardRef & { name?: string; description?: string | null; icon?: DashboardIcon | null },
  ): Promise<Board> {
    const ref = boardRef(input);
    await this.#access.getWritable({ ...ref, viewer: input.viewer });
    const details = dashboardDetailsUpdateSchema.parse({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.icon === undefined ? {} : { icon: input.icon }),
    });

    return this.#repository.updateBoard({
      ...ref,
      data: {
        ...details,
        // An emptied description is no description, not an empty paragraph.
        ...(details.description === "" ? { description: null } : {}),
      },
    });
  }

  /** The board, its widgets, every star on it and its stale legacy copy (AC199b). */
  async deleteBoard(input: BoardRef): Promise<Board> {
    const ref = boardRef(input);
    await this.#access.getWritable({ ...ref, viewer: input.viewer });
    return this.#repository.deleteBoard(ref);
  }

  /**
   * Who a new board is My dashboard of: its maker, when it takes the default name and they have
   * none marked in the project yet, so a renamed My dashboard keeps that place (AC163).
   */
  async #newMyDashboardOwner(input: {
    projectId: string;
    name: string;
    createdById: string | undefined;
  }): Promise<string | null> {
    const { projectId, name, createdById } = input;
    if (createdById === undefined || name !== MY_DASHBOARD_NAME) return null;
    const boards = await this.#repository.findBoardsInProjects({ projectIds: [projectId] });
    const marked = boards.some((board) => board.myDashboardOfUserId === createdById);
    return marked ? null : createdById;
  }

  async #starredIds(input: {
    projectId: string;
    viewer?: DashboardViewer;
    sharedProjectIds: readonly string[];
  }): Promise<ReadonlySet<string>> {
    if (input.viewer === undefined) return new Set();
    return new Set(
      await this.#repository.findStarredDashboardIds({
        projectId: input.projectId,
        userId: input.viewer.userId,
        sharedProjectIds: input.sharedProjectIds,
      }),
    );
  }
}

const boardRef = (input: { projectId: string; dashboardId: string }) => ({
  projectId: projectIdSchema.parse(input.projectId),
  dashboardId: dashboardIdSchema.parse(input.dashboardId),
});
