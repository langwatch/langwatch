/**
 * @vitest-environment node
 * A member's own placements on every sidebar (ADR-003, Revisions R8): a star on an area, Add
 * existing and Remove from <area>, over each board's shared home. Application over memory.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import {
  DashboardNotFoundError,
  type DashboardScope,
  type DashboardSidebar,
  type DashboardSidebarPlacements,
} from "@langwatch/dashboard-contract";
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
const CODING_AGENTS: DashboardSidebar = { area: "me" };
const IN_SHOP: DashboardSidebar = { area: "llm-ops", projectId: SHOP };
const IN_OPS: DashboardSidebar = { area: "llm-ops", projectId: OPS };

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
    myDashboardOfUserId,
  }: {
    name: string;
    projectId?: string;
    scope?: DashboardScope;
    createdById?: string;
    homeProduct?: "llm-ops" | "me" | "gateway" | "governance";
    myDashboardOfUserId?: string;
  }) => {
    const made = await repositories.boards.createBoard({
      id: `board-${name}`,
      projectId,
      name,
      createdById,
      scope,
      homeProduct,
      ...(myDashboardOfUserId ? { myDashboardOfUserId } : {}),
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

const sameSidebar = (a: DashboardSidebar, b: DashboardSidebar) =>
  JSON.stringify(a) === JSON.stringify(b);

/** One sidebar's placements as the member reads them; none stored is NONE. */
async function placements({
  app,
  userId = ME,
  sidebar,
  organizationId = ACME,
}: {
  app: App;
  userId?: string;
  sidebar: DashboardSidebar;
  organizationId?: string;
}): Promise<Omit<DashboardSidebarPlacements["sidebars"][number], "sidebar">> {
  const { sidebars } = await app.getSidebarPlacements({ organizationId, viewer: { userId } });
  const found = sidebars.find((placing) => sameSidebar(placing.sidebar, sidebar));
  return found ? { addedIds: found.addedIds, removedIds: found.removedIds } : NONE;
}

const placing = (sidebar: DashboardSidebar) =>
  ({ organizationId: ACME, viewer: { userId: ME }, sidebar }) as const;

const libraryRow = (app: App, dashboardId: string) =>
  app.getBoardInOrganization({ organizationId: ACME, viewer: { userId: ME }, dashboardId });

describe("a member's own placements on every sidebar", () => {
  describe("given Agent health, an Organization board homed in LLM Ops", () => {
    /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
    it("adds it to my Coding agents only, the board and others' sidebars unchanged", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const agentHealth = await board({ name: "Agent health" });
      const before = await libraryRow(app, agentHealth.id);

      await expect(
        app.addToSidebar({ ...placing(CODING_AGENTS), dashboardIds: [agentHealth.id] }),
      ).resolves.toEqual({ success: true });

      await expect(placements({ app, sidebar: CODING_AGENTS })).resolves.toEqual({
        addedIds: [agentHealth.id],
        removedIds: [],
      });
      await expect(placements({ app, userId: COLLEAGUE, sidebar: CODING_AGENTS })).resolves.toEqual(
        NONE,
      );
      await expect(placements({ app, sidebar: IN_SHOP })).resolves.toEqual(NONE);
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

      await app.removeFromSidebar({ ...placing(CODING_AGENTS), dashboardId: teamSpend.id });

      await expect(placements({ app, sidebar: CODING_AGENTS })).resolves.toEqual({
        addedIds: [],
        removedIds: [teamSpend.id],
      });
      await expect(placements({ app, userId: COLLEAGUE, sidebar: CODING_AGENTS })).resolves.toEqual(
        NONE,
      );
      await expect(libraryRow(app, teamSpend.id)).resolves.toEqual(before);
    });

    /** @scenario "A removal holds until I add the board back" */
    it("keeps the removal through a rename and a change of scope", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const teamSpend = await board({ name: "Team spend", homeProduct: "me", createdById: ME });
      const viewer = { userId: ME };
      const ref = { projectId: SHOP, dashboardId: teamSpend.id, viewer };
      await app.removeFromSidebar({ ...placing(CODING_AGENTS), dashboardId: teamSpend.id });

      await app.updateBoard({ ...ref, name: "Team spend, renamed" });
      await app.setDashboardScope({ ...ref, scope: "PRIVATE" });
      await app.setDashboardScope({ ...ref, scope: "ORGANIZATION" });

      await expect(placements({ app, sidebar: CODING_AGENTS })).resolves.toEqual({
        addedIds: [],
        removedIds: [teamSpend.id],
      });
    });

    /** @scenario "Add existing brings back a board I removed" */
    it("takes the removal back once I add it again", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const teamSpend = await board({ name: "Team spend", homeProduct: "me" });
      await app.removeFromSidebar({ ...placing(CODING_AGENTS), dashboardId: teamSpend.id });

      await app.addToSidebar({ ...placing(CODING_AGENTS), dashboardIds: [teamSpend.id] });

      const { removedIds } = await placements({ app, sidebar: CODING_AGENTS });
      expect(removedIds).toEqual([]);
    });
  });

  describe("when I star three boards on one area, one after another", () => {
    /** @scenario "Starred boards list oldest star first, and I can drag them" */
    it("answers oldest star first; a repeat keeps its place, a re-star goes last", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const answerQuality = await board({ name: "Answer quality" });
      const agentHealth = await board({ name: "Agent health" });
      const teamSpend = await board({ name: "Team spend" });
      const gateway = placing({ area: "gateway" });
      for (const starred of [answerQuality, agentHealth, teamSpend]) {
        await app.addToSidebar({ ...gateway, dashboardIds: [starred.id] });
      }
      await app.addToSidebar({ ...gateway, dashboardIds: [answerQuality.id] });

      await expect(placements({ app, sidebar: { area: "gateway" } })).resolves.toEqual({
        addedIds: [answerQuality.id, agentHealth.id, teamSpend.id],
        removedIds: [],
      });

      await app.removeFromSidebar({ ...gateway, dashboardId: answerQuality.id });
      await app.addToSidebar({ ...gateway, dashboardIds: [answerQuality.id] });

      const { addedIds } = await placements({ app, sidebar: { area: "gateway" } });
      expect(addedIds).toEqual([agentHealth.id, teamSpend.id, answerQuality.id]);
    });
  });

  describe("when I tick areas in Star on", () => {
    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("places it on Gateway, Governance and one project, for me alone", async () => {
      const { appReading, board } = acme();
      const viewOnly = appReading([SHOP, OPS], ["analytics:view"]);
      const teamSpend = await board({ name: "Team spend" });
      const before = await libraryRow(viewOnly, teamSpend.id);

      for (const sidebar of [{ area: "gateway" }, { area: "governance" }, IN_OPS] as const) {
        await viewOnly.addToSidebar({ ...placing(sidebar), dashboardIds: [teamSpend.id] });
      }

      for (const sidebar of [{ area: "gateway" }, { area: "governance" }, IN_OPS] as const) {
        await expect(placements({ app: viewOnly, sidebar })).resolves.toEqual({
          addedIds: [teamSpend.id],
          removedIds: [],
        });
      }
      await expect(placements({ app: viewOnly, sidebar: IN_SHOP })).resolves.toEqual(NONE);
      await expect(
        placements({ app: viewOnly, userId: COLLEAGUE, sidebar: IN_OPS }),
      ).resolves.toEqual(NONE);
      await expect(libraryRow(viewOnly, teamSpend.id)).resolves.toEqual(before);
    });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("refuses a project I do not read as not found, storing nothing", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP]);
      const teamSpend = await board({ name: "Team spend" });

      await expect(
        app.addToSidebar({ ...placing(IN_OPS), dashboardIds: [teamSpend.id] }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(placements({ app, sidebar: IN_OPS })).resolves.toEqual(NONE);
    });
  });

  describe("given my My dashboard in Shop", () => {
    /** @scenario "I can remove My dashboard from my sidebar like any other board" */
    it("takes it out of my Shop sidebar, keeps it, and Add existing brings it back", async () => {
      const { appReading, board, repositories } = acme();
      const app = appReading([SHOP, OPS]);
      const mine = await board({
        name: "My dashboard",
        scope: "PRIVATE",
        createdById: ME,
        myDashboardOfUserId: ME,
      });

      await app.removeFromSidebar({ ...placing(IN_SHOP), dashboardId: mine.id });

      await expect(placements({ app, sidebar: IN_SHOP })).resolves.toEqual({
        addedIds: [],
        removedIds: [mine.id],
      });
      const shopBoards = await repositories.boards.findBoardsInProjects({ projectIds: [SHOP] });
      expect(shopBoards.map(({ id }) => id)).toEqual([mine.id]);

      await app.addToSidebar({ ...placing(IN_SHOP), dashboardIds: [mine.id] });

      await expect(placements({ app, sidebar: IN_SHOP })).resolves.toEqual({
        addedIds: [mine.id],
        removedIds: [],
      });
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

      await viewOnly.addToSidebar({ ...placing(CODING_AGENTS), dashboardIds: [added.id] });
      await viewOnly.removeFromSidebar({ ...placing(IN_SHOP), dashboardId: removed.id });

      await expect(placements({ app: viewOnly, sidebar: CODING_AGENTS })).resolves.toEqual({
        addedIds: [added.id],
        removedIds: [],
      });
      await expect(placements({ app: viewOnly, sidebar: IN_SHOP })).resolves.toEqual({
        addedIds: [],
        removedIds: [removed.id],
      });
      await expect(
        placements({ app: viewOnly, userId: COLLEAGUE, sidebar: CODING_AGENTS }),
      ).resolves.toEqual(NONE);
      await expect(
        placements({ app: viewOnly, sidebar: CODING_AGENTS, organizationId: GLOBEX }),
      ).resolves.toEqual(NONE);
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
      const codingAgents = placing(CODING_AGENTS);

      await expect(
        app.addToSidebar({ ...codingAgents, dashboardIds: [seen.id, theirs.id] }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(
        app.removeFromSidebar({ ...codingAgents, dashboardId: inOps.id }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(
        app.addToSidebar({ ...codingAgents, dashboardIds: ["board-gone"] }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);

      await expect(placements({ app, sidebar: CODING_AGENTS })).resolves.toEqual(NONE);
    });
  });
});
