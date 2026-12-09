import {
  DashboardNotFoundError,
  dashboardSidebarAreaSchema,
  type DashboardSidebarArea,
  type DashboardSidebarPlacement,
  type DashboardSidebarPlacements,
  type DashboardViewer,
} from "@langwatch/dashboard-contract";
import { z } from "zod";

import type { BoardRepository, SidebarPlacementKey } from "../repositories/board.repository.ts";
import type { OrganizationBoardService } from "./organization-board.service.ts";

const placementKeySchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
  homeProduct: dashboardSidebarAreaSchema,
});

type Placing = Readonly<{
  organizationId: string;
  viewer: DashboardViewer;
  homeProduct: DashboardSidebarArea;
}>;

/**
 * Each member's own Add existing and Remove from <area> in the Coding agents and LLM Ops
 * sidebars (ADR-003, decision 2): overlays on the boards homed there, never a change to a board.
 * A write needs only that the member may see each board, as the library lists it.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
export class DashboardSidebarPlacementService {
  #repository: BoardRepository;
  #library: Pick<OrganizationBoardService, "findBoards">;

  private constructor(options: {
    repository: BoardRepository;
    library: Pick<OrganizationBoardService, "findBoards">;
  }) {
    this.#repository = options.repository;
    this.#library = options.library;
  }

  static create(options: {
    repository: BoardRepository;
    library: Pick<OrganizationBoardService, "findBoards">;
  }): DashboardSidebarPlacementService {
    return new DashboardSidebarPlacementService(options);
  }

  /** The ids only; the browser lists those the library still lists, so a gone board is skipped. */
  async getPlacements(input: {
    organizationId: string;
    userId: string;
    homeProduct: DashboardSidebarArea;
  }): Promise<DashboardSidebarPlacements> {
    return this.#repository.findSidebarPlacements(placementKeySchema.parse(input));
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
    homeProduct,
    dashboardIds,
    placement,
  }: Placing & {
    dashboardIds: readonly string[];
    placement: DashboardSidebarPlacement;
  }): Promise<{ success: true }> {
    const key: SidebarPlacementKey = placementKeySchema.parse({
      organizationId,
      userId: viewer.userId,
      homeProduct,
    });
    // One unseen board refuses the whole write, so nothing is stored for any of them.
    const seen = new Set(
      (await this.#library.findBoards({ organizationId, viewer })).map(({ id }) => id),
    );
    if (!dashboardIds.every((id) => seen.has(id))) {
      throw new DashboardNotFoundError({ organizationId });
    }
    await this.#repository.placeOnSidebar({ ...key, dashboardIds, placement });
    return { success: true };
  }
}
