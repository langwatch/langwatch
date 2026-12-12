import type { AuthzApi } from "@langwatch/authz-contract";
import {
  dashboardHomeProductSchema,
  DashboardHomeNeedsOrgScopeError,
  DashboardNotFoundError,
  DashboardPersonalProjectHomeError,
  dashboardScopeAfterMove,
  dashboardScopeSchema,
  DashboardScopeAuthorOnlyError,
  homeAllowsScope,
  isDashboardAuthor,
  PERSONAL_PROJECT_HOME_PRODUCT,
  type Board,
  type DashboardHomeProduct,
  type DashboardProject,
  type DashboardScope,
  type DashboardScopeImpact,
  type DashboardScopeProjects,
  type DashboardViewer,
} from "@langwatch/dashboard-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { BoardRepository } from "../repositories/board.repository.ts";
import type { DashboardAccessService } from "./dashboard-access.service.ts";

/** A board named by a member, from the project they are in. */
type BoardAsk = Readonly<{ projectId: string; dashboardId: string; viewer: DashboardViewer }>;

/** The most projects one Project chip lists; an organization with more shows its first by name. */
const MAX_SCOPE_PROJECTS = 500;

const projectOf = ({ id, name, slug }: DashboardProject): DashboardProject => ({ id, name, slug });

/**
 * Changing who sees a board, and the product it is homed in. Only its author changes the scope,
 * in the project that owns it; a project administrator is refused like any other member.
 * Spec: dashboards-v2.feature AC174 to AC182; dashboards-organization-area.feature (Move).
 */
export class DashboardScopeService {
  #repository: BoardRepository;
  #access: DashboardAccessService;
  #projects: ProjectApi;
  #authz: AuthzApi;

  private constructor(options: {
    repository: BoardRepository;
    access: DashboardAccessService;
    projects: ProjectApi;
    authz: AuthzApi;
  }) {
    this.#repository = options.repository;
    this.#access = options.access;
    this.#projects = options.projects;
    this.#authz = options.authz;
  }

  static create(options: {
    repository: BoardRepository;
    access: DashboardAccessService;
    projects: ProjectApi;
    authz: AuthzApi;
  }): DashboardScopeService {
    return new DashboardScopeService(options);
  }

  /**
   * A personal project's board is a Coding agents one, so it is never set to Project, not even
   * the Project it was stored at before that rule. A scope it already has is kept with no write.
   */
  async setScope(input: BoardAsk & { scope: DashboardScope }): Promise<Board> {
    const scope = dashboardScopeSchema.parse(input.scope);
    const board = await this.#access.homedOne(await this.#authored(input));
    if (!homeAllowsScope({ homeProduct: board.homeProduct, scope })) {
      throw new DashboardHomeNeedsOrgScopeError(board.homeProduct);
    }
    if (board.scope === scope) return board;

    const updated = await this.#repository.updateBoard({
      projectId: board.projectId,
      dashboardId: board.id,
      data: { scope, ...(await this.#organizationStamp({ board, scope })) },
    });
    return { ...updated, homeProduct: board.homeProduct };
  }

  /**
   * Rehomes a board the member may write here; its owning project never changes. A Project board
   * leaving LLM Ops becomes Only me in the same write, its author's call alone, as setScope is.
   * A personal project's board stays in Coding agents.
   */
  async move(input: BoardAsk & { homeProduct: DashboardHomeProduct }): Promise<Board> {
    const homeProduct = dashboardHomeProductSchema.parse(input.homeProduct);
    const board = await this.#access.getWritable(input);
    if (await this.#access.findPersonalOwner({ projectId: board.projectId })) {
      if (homeProduct !== PERSONAL_PROJECT_HOME_PRODUCT) {
        throw new DashboardPersonalProjectHomeError(homeProduct);
      }
      return { ...board, homeProduct };
    }
    if (board.homeProduct === homeProduct) return board;

    const scope = dashboardScopeAfterMove({ board, viewer: input.viewer, homeProduct });
    if (scope === "author-only") throw new DashboardScopeAuthorOnlyError();
    return this.#repository.updateBoard({
      projectId: board.projectId,
      dashboardId: board.id,
      data: { homeProduct, ...(scope === board.scope ? {} : { scope }) },
    });
  }

  /** Stamped once and kept: it is what lists the board in the organization's other projects. */
  async #organizationStamp({
    board,
    scope,
  }: {
    board: Board;
    scope: DashboardScope;
  }): Promise<{ organizationId?: string }> {
    if (scope !== "ORGANIZATION") return {};
    return { organizationId: await this.#projects.getOrganizationId(board.projectId) };
  }

  /** What a narrower scope would take from other members; the author's to read. */
  async getImpact(input: BoardAsk): Promise<DashboardScopeImpact> {
    const board = await this.#authored(input);
    const otherStars = await this.#repository.countOtherStars({
      projectId: board.projectId,
      dashboardId: board.id,
      userId: input.viewer.userId,
    });
    return { otherStars };
  }

  /**
   * The projects an Organization board opens under for this member: those of its organization
   * where they hold `analytics:view`, by name, with the project that owns it named either way.
   */
  async listProjects(input: BoardAsk): Promise<DashboardScopeProjects> {
    const found = await this.#access.findReadable(input);
    const organizationId = found?.board.organizationId ?? null;
    if (!found || found.board.scope !== "ORGANIZATION" || organizationId === null) {
      throw new DashboardNotFoundError({ projectId: input.projectId });
    }

    const projectIds = await this.#projects.findLiveNonGovernanceIdsByOrganization({
      organizationId,
    });
    const candidates = await this.#projects.listNamesByIds({
      projectIds: [...new Set([found.board.projectId, ...projectIds.slice(0, MAX_SCOPE_PROJECTS)])],
    });
    const decision = await this.#authz.canBatchByIds({
      principal: { type: "user", id: input.viewer.userId },
      permission: "analytics:view",
      organizationId,
      teams: [],
      projects: candidates.map(({ id, teamId }) => ({ projectId: id, teamId })),
    });

    const owner = candidates.find(({ id }) => id === found.board.projectId);
    if (!owner) throw new DashboardNotFoundError({ projectId: input.projectId });
    return {
      ownerProject: projectOf(owner),
      projects: candidates
        .filter(({ id }) => decision.projects.get(id) === true)
        .map(projectOf)
        .toSorted((left, right) => left.name.localeCompare(right.name)),
    };
  }

  /** The member's own board, in the project that owns it; anyone else is refused by name. */
  async #authored(input: BoardAsk): Promise<Board> {
    const board = await this.#access.getWritable(input);
    if (!isDashboardAuthor({ board, viewer: input.viewer })) {
      throw new DashboardScopeAuthorOnlyError();
    }
    return board;
  }
}
