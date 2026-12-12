import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type Board,
  DashboardDataFromRefusedError,
  dashboardDataFromSchema,
  dashboardIdSchema,
  projectIdSchema,
  type DashboardDataFrom,
  type DashboardDataFromSources,
  type DashboardProject,
  type DashboardViewer,
} from "@langwatch/dashboard-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { BoardRepository } from "../repositories/board.repository.ts";
import type { DashboardAccessService } from "./dashboard-access.service.ts";

/**
 * What a member must hold in the organization to read Gateway or Governance on a board: the
 * permission each product's own pages ask (ADR-003, Revisions R10: no review beyond it).
 */
const PRODUCT_PERMISSIONS = {
  gateway: "virtualKeys:view",
  governance: "governance:view",
} as const;

type Reading = Readonly<{ organizationId: string; viewer: DashboardViewer }>;

/** What the service reads of the project peer: the organization's projects, by kind. */
type DataFromProjects = Pick<
  ProjectApi,
  "findLiveNonGovernanceIdsByOrganization" | "listNamesByIds" | "getOrganizationId"
>;

/**
 * A board's Data from (ADR-003, decision 5): what a member may pick, and setting it on a board
 * they may edit. Only the source changes; scope, home and widgets stay as they are. Each reader
 * then reads it under their own permissions, which the query layer asks on every run.
 */
export class DashboardDataFromService {
  #repository: BoardRepository;
  #access: DashboardAccessService;
  #projects: DataFromProjects;
  #authz: Pick<AuthzApi, "can">;

  private constructor(options: {
    repository: BoardRepository;
    access: DashboardAccessService;
    projects: DataFromProjects;
    authz: Pick<AuthzApi, "can">;
  }) {
    this.#repository = options.repository;
    this.#access = options.access;
    this.#projects = options.projects;
    this.#authz = options.authz;
  }

  static create(options: {
    repository: BoardRepository;
    access: DashboardAccessService;
    projects: DataFromProjects;
    authz: Pick<AuthzApi, "can">;
  }): DashboardDataFromService {
    return new DashboardDataFromService(options);
  }

  /** The projects the member reads, never a personal one, and the products they may open. */
  async findSources({ organizationId, viewer }: Reading): Promise<DashboardDataFromSources> {
    const [projects, gateway, governance] = await Promise.all([
      this.#readableProjects({ organizationId, viewer }),
      this.#mayOpen({ organizationId, viewer, product: "gateway" }),
      this.#mayOpen({ organizationId, viewer, product: "governance" }),
    ]);
    return { projects, gateway, governance };
  }

  /**
   * Sets where the board's widgets read. The board must be one the member may edit here; a
   * source they may not pick is refused before anything is written.
   */
  async setDataFrom(input: {
    projectId: string;
    dashboardId: string;
    dataFrom: DashboardDataFrom;
    viewer: DashboardViewer;
  }): Promise<Board> {
    const projectId = projectIdSchema.parse(input.projectId);
    const dashboardId = dashboardIdSchema.parse(input.dashboardId);
    const dataFrom = dashboardDataFromSchema.parse(input.dataFrom);
    const { viewer } = input;
    // Homed before the write, so a committed write is never reported as failed.
    const { homeProduct } = await this.#access.homedOne(
      await this.#access.getWritable({ projectId, dashboardId, viewer }),
    );
    const organizationId = await this.#projects.getOrganizationId(projectId);
    if (!(await this.#mayPick({ dataFrom, organizationId, viewer }))) {
      throw new DashboardDataFromRefusedError(dataFrom.kind);
    }
    const updated = await this.#repository.updateBoard({
      projectId,
      dashboardId,
      data: { dataFrom },
    });
    return { ...updated, homeProduct };
  }

  /**
   * "All your data" is open to anyone: each reader reads only their own. Coding agents are the
   * member's own alone, to an organization admin too.
   */
  async #mayPick({
    dataFrom,
    organizationId,
    viewer,
  }: Reading & { dataFrom: DashboardDataFrom }): Promise<boolean> {
    switch (dataFrom.kind) {
      case "all":
        return true;
      case "coding-agents":
        return dataFrom.userId === viewer.userId;
      case "project": {
        const readable = await this.#readableProjects({ organizationId, viewer });
        return readable.some(({ id }) => id === dataFrom.projectId);
      }
      case "gateway":
      case "governance":
        return this.#mayOpen({ organizationId, viewer, product: dataFrom.kind });
    }
  }

  /** The organization's live projects the member reads, by name; personal projects are not. */
  async #readableProjects({ organizationId, viewer }: Reading): Promise<DashboardProject[]> {
    const liveIds = await this.#projects.findLiveNonGovernanceIdsByOrganization({
      organizationId,
    });
    const named = await this.#projects.listNamesByIds({ projectIds: liveIds });
    const shared = named.filter(({ isPersonal }) => !isPersonal).map(({ id }) => id);
    const readable = await this.#access.findProjects({
      organizationId,
      projectIds: shared,
      viewer,
    });
    return readable.toSorted((a, b) => a.name.localeCompare(b.name));
  }

  #mayOpen({
    organizationId,
    viewer,
    product,
  }: Reading & { product: keyof typeof PRODUCT_PERMISSIONS }): Promise<boolean> {
    return this.#authz.can({
      principal: { type: "user", id: viewer.userId },
      permission: PRODUCT_PERMISSIONS[product],
      scope: { type: "organization", id: organizationId },
    });
  }
}
