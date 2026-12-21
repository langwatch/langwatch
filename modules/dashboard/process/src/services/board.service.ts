import {
  DASHBOARD_KSUID_RESOURCE,
  dashboardCreateInputSchema,
  dashboardDetailsUpdateSchema,
  DashboardHomeNeedsOrgScopeError,
  dashboardHomeProductSchema,
  dashboardIdSchema,
  DashboardNotFoundError,
  DashboardPersonalProjectNeedsKeyError,
  DashboardPersonalProjectOwnerOnlyError,
  DashboardScopeAuthorOnlyError,
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  homeAllowsScope,
  homeProductIn,
  MY_DASHBOARD_NAME,
  newDashboardScope,
  projectIdSchema,
  type DashboardHomeProduct,
  type DashboardScope,
  type BoardSummary,
  type DashboardViewer,
} from "@langwatch/dashboard-contract";
import { generate } from "@langwatch/ksuid";

import type { BoardRecord, BoardRepository } from "../repositories/board.repository.ts";
import type { DashboardAccessService } from "./dashboard-access.service.ts";

/** A board, and who asks for it: a member, or a key that names no person by its id. */
type BoardRef = Readonly<{
  projectId: string;
  dashboardId: string;
  viewer?: DashboardViewer;
  apiKeyId?: string;
}>;

/**
 * The Dashboards area's boards (DashboardsV2): listing, opening, making, editing and deleting
 * them. Who sees a board is its scope's to say, through the access service; the Analytics
 * Reports boards are DashboardService's. Spec: dashboards-v2.feature AC170 to AC173, AC199.
 */
export class BoardService {
  #repository: BoardRepository;
  #access: DashboardAccessService;

  private constructor(options: { repository: BoardRepository; access: DashboardAccessService }) {
    this.#repository = options.repository;
    this.#access = options.access;
  }

  static create(options: {
    repository: BoardRepository;
    access: DashboardAccessService;
  }): BoardService {
    return new BoardService(options);
  }

  /** The boards the viewer may see here; `includeOrganization` adds the organization's. */
  async findBoards(input: {
    projectId: string;
    viewer?: DashboardViewer;
    apiKeyId?: string;
    includeOrganization?: boolean;
  }): Promise<BoardSummary[]> {
    const projectId = projectIdSchema.parse(input.projectId);
    const { viewer, apiKeyId } = input;
    const listed = await this.#access.listBoards({ projectId, viewer, apiKeyId });
    const guests = input.includeOrganization === true ? listed.guests : [];
    const boards = await this.#access.homed([...listed.home, ...guests]);
    const sharedProjectIds = [...new Set(guests.map((board) => board.projectId))];
    // Every guest is a board of the reader's own organization.
    const organizationId = guests[0]?.organizationId ?? null;

    const [starred, owners] = await Promise.all([
      this.#starredIds({ projectId, viewer: input.viewer, sharedProjectIds }),
      this.#access.findProjects({
        organizationId,
        projectIds: sharedProjectIds,
        viewer: input.viewer,
      }),
    ]);
    const ownerById = new Map(owners.map((owner) => [owner.id, owner]));

    return boards.map((board) => ({
      ...board,
      isStarred: starred.has(board.id),
      ownerProject: board.projectId === projectId ? null : (ownerById.get(board.projectId) ?? null),
    }));
  }

  /** The board the viewer may open here, at home or as the organization's guest. */
  async getBoard(input: BoardRef): Promise<BoardRecord> {
    const ref = boardRef(input);
    const found = await this.#access.findReadable({ ...ref, ...readerOf(input) });
    if (!found) throw new DashboardNotFoundError({ projectId: ref.projectId });
    return this.#access.homedOne(found.board);
  }

  /**
   * A new board at Project, homed in LLM Ops unless named; in a personal project Only me in Coding
   * agents, made by its owner or a key naming nobody (recorded, authorless), else refused. Starred
   * for its maker when asked (ADR-003, decision 6) or for their My dashboard (AC160b, AC170).
   */
  async createBoard(input: {
    projectId: string;
    name: string;
    createdById?: string;
    /** The key naming no person that makes it: only it, and a personal project's owner, see it. */
    createdByApiKeyId?: string;
    scope?: DashboardScope;
    homeProduct?: DashboardHomeProduct;
    starred?: boolean;
  }): Promise<BoardRecord> {
    const {
      createdById: named,
      createdByApiKeyId,
      scope: asked,
      homeProduct: home,
      starred = false,
      ...fields
    } = input;
    const parsed = dashboardCreateInputSchema.parse(fields);
    const personal = await this.#access.findPersonalOwner({ projectId: parsed.projectId });
    const isPersonalProject = personal !== undefined;
    // A legacy key names nobody and has no id: it could never reopen an Only me board made here.
    if (isPersonalProject && named === undefined && createdByApiKeyId === undefined) {
      throw new DashboardPersonalProjectNeedsKeyError();
    }
    // Anyone else's board here starts at Only me, which the owner, the only member, never sees.
    if (named !== undefined && personal !== undefined && named !== personal.ownerUserId) {
      throw new DashboardPersonalProjectOwnerOnlyError();
    }
    const homeProduct = homeProductIn({
      homeProduct: dashboardHomeProductSchema.parse(home ?? DEFAULT_DASHBOARD_HOME_PRODUCT),
      isPersonalProject,
    });
    const fallback = newDashboardScope({
      name: parsed.name,
      createdById: named,
      isPersonalProject,
    });
    const scope = asked ?? fallback;
    if (!homeAllowsScope({ homeProduct, scope })) {
      throw new DashboardHomeNeedsOrgScopeError(homeProduct);
    }
    // Who sees a board is its author's call; a key naming nobody is none, so it takes the default,
    // in a team project too: no Organization board. Checked before the write, so a refused scope
    // leaves no board behind.
    if (scope !== fallback && named === undefined) throw new DashboardScopeAuthorOnlyError();
    const { organizationId } =
      scope === fallback
        ? { organizationId: null }
        : await this.#access.getScopeStamp({ projectId: parsed.projectId, scope });

    const myDashboardOfUserId = await this.#newMyDashboardOwner({
      projectId: parsed.projectId,
      name: parsed.name,
      createdById: named,
    });
    const board = await this.#repository.createBoard({
      id: generate(DASHBOARD_KSUID_RESOURCE).toString(),
      projectId: parsed.projectId,
      name: parsed.name,
      createdById: named ?? null,
      // A person's own key is that person: only a key naming nobody is recorded.
      createdByApiKeyId: named === undefined ? (createdByApiKeyId ?? null) : null,
      scope,
      homeProduct,
      organizationId,
      myDashboardOfUserId,
    });
    // Stored as an ordinary star, so unstarring it later removes it for good.
    if (named !== undefined && (starred || parsed.name === MY_DASHBOARD_NAME)) {
      await this.#repository.addStar({
        projectId: parsed.projectId,
        userId: named,
        star: { kind: "board", dashboardId: board.id },
      });
    }
    return board;
  }

  /** The board's name and description; an absent field is left as it is. */
  async updateBoard(
    input: BoardRef & { name?: string; description?: string | null },
  ): Promise<BoardRecord> {
    const ref = boardRef(input);
    // Homed before the write, so a committed write is never reported as failed.
    const { homeProduct } = await this.#access.homedOne(
      await this.#access.getWritable({ ...ref, ...readerOf(input) }),
    );
    const details = dashboardDetailsUpdateSchema.parse({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
    });

    const updated = await this.#repository.updateBoard({
      ...ref,
      data: {
        ...details,
        // An emptied description is no description, not an empty paragraph.
        ...(details.description === "" ? { description: null } : {}),
      },
    });
    return { ...updated, homeProduct };
  }

  /** The board, its widgets, every star on it and its stale legacy copy (AC199b). */
  async deleteBoard(input: BoardRef): Promise<BoardRecord> {
    const ref = boardRef(input);
    // Homed before the write, so a committed delete is never reported as failed.
    const { homeProduct } = await this.#access.homedOne(
      await this.#access.getWritable({ ...ref, ...readerOf(input) }),
    );
    return { ...(await this.#repository.deleteBoard(ref)), homeProduct };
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

const readerOf = ({ viewer, apiKeyId }: BoardRef) => ({ viewer, apiKeyId });
