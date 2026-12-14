import {
  DashboardNotFoundError,
  dashboardSidebarSchema,
  type DashboardSidebar,
  type DashboardSidebarPlacement,
  type DashboardSidebarPlacements,
  type DashboardSidebarPlacing,
  type DashboardViewer,
  type OrganizationBoard,
} from "@langwatch/dashboard-contract";
import { z } from "zod";

import type {
  BoardRepository,
  ProductSidebar,
  SidebarPlacementKey,
} from "../repositories/board.repository.ts";
import { sidebarColumnOf } from "../rules/sidebar-placement-column.rules.ts";
import type { OrganizationBoardService } from "./organization-board.service.ts";

const placementKeySchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
});

type Library = Pick<OrganizationBoardService, "findBoards" | "findReadableProjects">;

type Placing = Readonly<{
  organizationId: string;
  viewer: DashboardViewer;
  sidebar: DashboardSidebar;
}>;

/**
 * Each member's own placements on every sidebar (ADR-003, Revisions R8): a star, Add existing and
 * Remove from <area> are one placement. Dashboards stars stay DashboardFavourite rows; products'
 * are DashboardSidebarPlacement rows. A write needs only that the member may see each board.
 */
export class DashboardSidebarPlacementService {
  #repository: BoardRepository;
  #library: Library;

  private constructor(options: { repository: BoardRepository; library: Library }) {
    this.#repository = options.repository;
    this.#library = options.library;
  }

  static create(options: {
    repository: BoardRepository;
    library: Library;
  }): DashboardSidebarPlacementService {
    return new DashboardSidebarPlacementService(options);
  }

  /**
   * Every sidebar holding a placement, Dashboards first. Dashboards answers only stars on boards
   * the library lists; a product's ids are as stored, and the browser skips those it cannot see.
   */
  async getPlacements(input: {
    organizationId: string;
    viewer: DashboardViewer;
  }): Promise<DashboardSidebarPlacements> {
    const key: SidebarPlacementKey = placementKeySchema.parse({
      organizationId: input.organizationId,
      userId: input.viewer.userId,
    });
    const [library, rows] = await Promise.all([
      this.#library.findBoards(input),
      this.#repository.findSidebarPlacements(key),
    ]);
    const stars = await this.#starsOldestFirst({ userId: key.userId, library });
    const products = new Map<string, DashboardSidebarPlacing>();
    for (const row of rows) {
      const column = sidebarColumnOf(row.sidebar);
      const placing = products.get(column) ?? {
        sidebar: row.sidebar,
        addedIds: [],
        removedIds: [],
      };
      const ids = row.placement === "added" ? placing.addedIds : placing.removedIds;
      ids.push(row.dashboardId);
      products.set(column, placing);
    }
    const dashboards: DashboardSidebarPlacing[] =
      stars.length > 0
        ? [{ sidebar: { area: "dashboards" }, addedIds: stars, removedIds: [] }]
        : [];
    return { sidebars: [...dashboards, ...products.values()] };
  }

  async add(input: Placing & { dashboardIds: readonly string[] }): Promise<{ success: true }> {
    return this.#place({ ...input, placement: "added" });
  }

  async remove(input: Placing & { dashboardId: string }): Promise<{ success: true }> {
    return this.#place({ ...input, dashboardIds: [input.dashboardId], placement: "removed" });
  }

  async #place({
    organizationId,
    viewer,
    sidebar: rawSidebar,
    dashboardIds,
    placement,
  }: Placing & {
    dashboardIds: readonly string[];
    placement: DashboardSidebarPlacement;
  }): Promise<{ success: true }> {
    const key: SidebarPlacementKey = placementKeySchema.parse({
      organizationId,
      userId: viewer.userId,
    });
    const sidebar = dashboardSidebarSchema.parse(rawSidebar);
    // One unseen board refuses the whole write, so nothing is stored for any of them.
    const seen = new Map(
      (await this.#library.findBoards({ organizationId, viewer })).map((row) => [row.id, row]),
    );
    const boards = dashboardIds.flatMap((id) => seen.get(id) ?? []);
    if (boards.length !== dashboardIds.length) {
      throw new DashboardNotFoundError({ organizationId });
    }
    if (sidebar.area === "dashboards") {
      await this.#star({ userId: key.userId, boards, placement, organizationId });
      return { success: true };
    }
    await this.#mustReadSidebar({ organizationId, viewer, sidebar });
    await this.#repository.placeOnSidebar({ ...key, sidebar, dashboardIds, placement });
    return { success: true };
  }

  /**
   * A Dashboards placement is the board's star, stored under its owning project. A board whose
   * owner the member does not read shows no star in the library, so it takes none here either.
   */
  async #star({
    userId,
    boards,
    placement,
    organizationId,
  }: {
    userId: string;
    boards: readonly OrganizationBoard[];
    placement: DashboardSidebarPlacement;
    organizationId: string;
  }): Promise<void> {
    const owned = boards.flatMap((board) =>
      board.project ? [{ board, project: board.project }] : [],
    );
    if (owned.length !== boards.length) throw new DashboardNotFoundError({ organizationId });
    for (const { board, project } of owned) {
      const star = { kind: "board" as const, dashboardId: board.id };
      if (placement === "added") {
        await this.#repository.addStar({ projectId: project.id, userId, star });
      } else {
        await this.#repository.removeStar({ projectId: project.id, userId, star });
      }
    }
  }

  /** An LLM Ops sidebar is a project's: one the member does not read is not found. */
  async #mustReadSidebar({
    organizationId,
    viewer,
    sidebar,
  }: {
    organizationId: string;
    viewer: DashboardViewer;
    sidebar: ProductSidebar;
  }): Promise<void> {
    if (sidebar.area !== "llm-ops") return;
    const readable = await this.#library.findReadableProjects({ organizationId, viewer });
    if (!readable.some(({ id }) => id === sidebar.projectId)) {
      throw new DashboardNotFoundError({ organizationId });
    }
  }

  /** The member's stars on boards the library lists, oldest star first. */
  async #starsOldestFirst({
    userId,
    library,
  }: {
    userId: string;
    library: readonly OrganizationBoard[];
  }): Promise<string[]> {
    const starred = new Set(library.filter((row) => row.isStarred).map((row) => row.id));
    if (starred.size === 0) return [];
    const projectIds = [
      ...new Set(library.flatMap((row) => (row.isStarred && row.project ? [row.project.id] : []))),
    ];
    const ordered = await this.#repository.findStarredBoardIdsInProjects({ userId, projectIds });
    return ordered.filter((id) => starred.has(id));
  }
}
