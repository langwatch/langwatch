/**
 * Moving a board stored in a personal project, over the memory repositories the Prisma ones are
 * the twins of. @see modules/dashboard/specs/dashboards-organization-area.feature
 */
import type { DashboardHomeProduct } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestAuthz,
  createDashboardTestProjects,
  DASHBOARDS_ROLLED_OUT,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryBoardRepository } from "../../repositories/memory/memory.board.repository.ts";
import { DashboardAccessService } from "../dashboard-access.service.ts";
import { DashboardScopeService } from "../dashboard-scope.service.ts";

const PERSONAL = "project-personal";
const ME = "member-me";
const BOARD = "board-mine";

/** My Only me board, stored in my personal project in Coding agents. */
async function world() {
  const boards = MemoryBoardRepository.create();
  const projects = createDashboardTestProjects({ personalOwners: { [PERSONAL]: ME } });
  const authz = createDashboardTestAuthz();
  const access = DashboardAccessService.create({
    repository: boards,
    projects,
    rollout: DASHBOARDS_ROLLED_OUT,
    authz,
  });
  const scopes = DashboardScopeService.create({ repository: boards, access, projects, authz });
  await boards.createBoard({
    id: BOARD,
    projectId: PERSONAL,
    name: "Mine",
    createdById: ME,
    scope: "PRIVATE",
    homeProduct: "me",
  });
  const move = (homeProduct: DashboardHomeProduct) =>
    scopes.move({ projectId: PERSONAL, dashboardId: BOARD, viewer: { userId: ME }, homeProduct });
  const storedHome = async () => {
    const [row] = await boards.findBoardsByIds({ projectId: PERSONAL, dashboardIds: [BOARD] });
    return row?.homeProduct;
  };
  return { move, storedHome };
}

describe("DashboardScopeService.move()", () => {
  describe("given a board stored in my personal project", () => {
    /** @scenario "A board in my personal project cannot move out of Coding agents" */
    it("refuses LLM Ops, Gateway and Governance, and the board stays in Coding agents", async () => {
      const { move, storedHome } = await world();
      const refusalOf = (homeProduct: DashboardHomeProduct) =>
        move(homeProduct).then(
          () => "moved",
          (error: { code?: string }) => error.code,
        );

      const refused = [
        await refusalOf("llm-ops"),
        await refusalOf("gateway"),
        await refusalOf("governance"),
      ];

      expect(refused).toEqual(Array(3).fill("dashboard_personal_project_home"));
      expect(await storedHome()).toBe("me");
    });

    /** @scenario "A board in my personal project cannot move out of Coding agents" */
    it("answers a move to Coding agents with the board, still in Coding agents", async () => {
      const { move, storedHome } = await world();

      const moved = await move("me");

      expect([moved.id, moved.homeProduct]).toEqual([BOARD, "me"]);
      expect(await storedHome()).toBe("me");
    });
  });
});
