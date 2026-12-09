/**
 * @vitest-environment node
 * Add existing and Remove from <area> (ADR-003, decision 2): one member's own placements of a
 * board in the Coding agents or LLM Ops sidebar, over its shared home. Application over memory
 * repositories.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import { DashboardNotFoundError, type DashboardScope } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import { MemoryDashboardRepositories } from "../../repositories/memory/memory.dashboard.repositories.ts";
import {
  createDashboardTestApp,
  createDashboardTestAuthz,
  createDashboardTestProjects,
  createDashboardTestUsers,
} from "./dashboard.fixture.ts";

const ACME = "organization-acme";
const GLOBEX = "organization-globex";
const SHOP = "project-shop";
const OPS = "project-ops";
const ME = "member-me";
const COLLEAGUE = "member-colleague";
const NONE = { addedIds: [], removedIds: [] };

/** Acme with Shop and Ops; each member's app reads the projects given, over one store. */
function acme() {
  const repositories = MemoryDashboardRepositories.create();
  const projects = createDashboardTestProjects({ organizations: { [SHOP]: ACME, [OPS]: ACME } });
  const appReading = (readable: readonly string[], permissions?: readonly string[]) =>
    createDashboardTestApp({
      repositories,
      dependencies: {
        projects,
        authz: createDashboardTestAuthz({
          openProjectIds: readable,
          ...(permissions ? { permissions } : {}),
        }),
        users: createDashboardTestUsers(),
      },
    });
  const board = async ({
    name,
    projectId = SHOP,
    scope = "ORGANIZATION",
    createdById = COLLEAGUE,
    homeProduct = "llm-ops",
  }: {
    name: string;
    projectId?: string;
    scope?: DashboardScope;
    createdById?: string;
    homeProduct?: "llm-ops" | "me";
  }) => {
    const made = await repositories.boards.createBoard({
      id: `board-${name}`,
      projectId,
      name,
      createdById,
      scope,
      homeProduct,
    });
    if (scope !== "ORGANIZATION") return made;
    return repositories.boards.updateBoard({
      projectId,
      dashboardId: made.id,
      data: { organizationId: ACME },
    });
  };
  return { repositories, appReading, board };
}

type App = ReturnType<ReturnType<typeof acme>["appReading"]>;

const placements = (app: App, userId: string, homeProduct: "llm-ops" | "me", org = ACME) =>
  app.getSidebarPlacements({ organizationId: org, userId, homeProduct });

const libraryRow = (app: App, dashboardId: string) =>
  app.getBoardInOrganization({ organizationId: ACME, viewer: { userId: ME }, dashboardId });

describe("a member's own Coding agents and LLM Ops sidebars", () => {
  describe("given Agent health, an Organization board homed in LLM Ops", () => {
    /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
    it("adds it to my Coding agents only, and leaves the board and the colleague's as they were", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const agentHealth = await board({ name: "Agent health" });
      const before = await libraryRow(app, agentHealth.id);

      await expect(
        app.addToSidebar({
          organizationId: ACME,
          viewer: { userId: ME },
          homeProduct: "me",
          dashboardIds: [agentHealth.id],
        }),
      ).resolves.toEqual({ success: true });

      await expect(placements(app, ME, "me")).resolves.toEqual({
        addedIds: [agentHealth.id],
        removedIds: [],
      });
      await expect(placements(app, COLLEAGUE, "me")).resolves.toEqual(NONE);
      await expect(placements(app, ME, "llm-ops")).resolves.toEqual(NONE);
      await expect(libraryRow(app, agentHealth.id)).resolves.toEqual(before);
    });
  });

  describe("given Team spend, an Organization board homed in Coding agents", () => {
    /** @scenario "Remove from <area> takes a board out of that sidebar, for me only" */
    it("removes it from my Coding agents only and does not delete or change it", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const teamSpend = await board({ name: "Team spend", homeProduct: "me" });
      const before = await libraryRow(app, teamSpend.id);

      await app.removeFromSidebar({
        organizationId: ACME,
        viewer: { userId: ME },
        homeProduct: "me",
        dashboardId: teamSpend.id,
      });

      await expect(placements(app, ME, "me")).resolves.toEqual({
        addedIds: [],
        removedIds: [teamSpend.id],
      });
      await expect(placements(app, COLLEAGUE, "me")).resolves.toEqual(NONE);
      await expect(libraryRow(app, teamSpend.id)).resolves.toEqual(before);
    });

    /** @scenario "A removal holds until I add the board back" */
    it("keeps the removal through a rename and a move to Gateway and back", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const teamSpend = await board({ name: "Team spend", homeProduct: "me", createdById: ME });
      const viewer = { userId: ME };
      const ref = { projectId: SHOP, dashboardId: teamSpend.id, viewer };
      await app.removeFromSidebar({
        organizationId: ACME,
        viewer,
        homeProduct: "me",
        dashboardId: teamSpend.id,
      });

      await app.updateBoard({ ...ref, name: "Team spend, renamed" });
      await app.moveBoard({ ...ref, homeProduct: "gateway" });
      await app.moveBoard({ ...ref, homeProduct: "me" });

      await expect(placements(app, ME, "me")).resolves.toEqual({
        addedIds: [],
        removedIds: [teamSpend.id],
      });
    });

    /** @scenario "Add existing brings back a board I removed" */
    it("takes the removal back once I add it again", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const teamSpend = await board({ name: "Team spend", homeProduct: "me" });
      const place = { organizationId: ACME, viewer: { userId: ME }, homeProduct: "me" } as const;
      await app.removeFromSidebar({ ...place, dashboardId: teamSpend.id });

      await app.addToSidebar({ ...place, dashboardIds: [teamSpend.id] });

      const { removedIds } = await placements(app, ME, "me");
      expect(removedIds).toEqual([]);
    });
  });

  describe("when I add a board to Coding agents and remove another from LLM Ops in Acme", () => {
    /** @scenario "My additions and removals are stored per member, organization and area" */
    it("answers each sidebar to me alone, leaving stars, boards and Globex untouched", async () => {
      const { appReading, board, repositories } = acme();
      const viewOnly = appReading([SHOP, OPS], ["analytics:view"]);
      const added = await board({ name: "Added" });
      const removed = await board({ name: "Removed" });
      const boardsBefore = await repositories.boards.findBoardsInProjects({ projectIds: [SHOP] });
      const viewer = { userId: ME };

      await viewOnly.addToSidebar({
        organizationId: ACME,
        viewer,
        homeProduct: "me",
        dashboardIds: [added.id],
      });
      await viewOnly.removeFromSidebar({
        organizationId: ACME,
        viewer,
        homeProduct: "llm-ops",
        dashboardId: removed.id,
      });

      await expect(placements(viewOnly, ME, "me")).resolves.toEqual({
        addedIds: [added.id],
        removedIds: [],
      });
      await expect(placements(viewOnly, ME, "llm-ops")).resolves.toEqual({
        addedIds: [],
        removedIds: [removed.id],
      });
      await expect(placements(viewOnly, COLLEAGUE, "me")).resolves.toEqual(NONE);
      await expect(placements(viewOnly, ME, "me", GLOBEX)).resolves.toEqual(NONE);
      await expect(
        repositories.boards.findStarredBoardIdsInProjects({ userId: ME, projectIds: [SHOP] }),
      ).resolves.toEqual([]);
      await expect(
        repositories.boards.findBoardsInProjects({ projectIds: [SHOP] }),
      ).resolves.toEqual(boardsBefore);
    });

    /** @scenario "My additions and removals are stored per member, organization and area" */
    it("refuses a board I may not see as not found and stores nothing", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP]);
      const seen = await board({ name: "Seen" });
      const theirs = await board({ name: "Their own", scope: "PRIVATE" });
      const inOps = await board({ name: "Ops only", projectId: OPS, scope: "PROJECT" });
      const place = { organizationId: ACME, viewer: { userId: ME }, homeProduct: "me" } as const;

      await expect(
        app.addToSidebar({ ...place, dashboardIds: [seen.id, theirs.id] }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(
        app.removeFromSidebar({ ...place, dashboardId: inOps.id }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(
        app.addToSidebar({ ...place, dashboardIds: ["board-gone"] }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);

      await expect(placements(app, ME, "me")).resolves.toEqual(NONE);
    });
  });
});
