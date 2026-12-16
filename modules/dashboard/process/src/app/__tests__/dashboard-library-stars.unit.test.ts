/**
 * @vitest-environment node
 * Stars from the organization's Dashboards library (ADR-003, decision 2): one DashboardFavourite
 * row per member and board under the owning project, read back as each library row's
 * `isStarred` across the projects the member reads. Application over memory repositories.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import {
  DashboardNotFoundError,
  type DashboardScope,
  type DashboardStar,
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
const SHOP = "project-shop";
const OPS = "project-ops";
const ME = "member-me";
const COLLEAGUE = "member-colleague";

const starOf = (dashboardId: string): DashboardStar => ({ kind: "board", dashboardId });

/** Acme with Shop and Ops; each member's app reads the projects given, over one store. */
function acme() {
  const repositories = MemoryDashboardRepositories.create();
  const projects = createDashboardTestProjects({ organizations: { [SHOP]: ACME, [OPS]: ACME } });
  const appReading = (
    readable: readonly string[],
    permissions?: readonly string[],
  ): ReturnType<typeof createDashboardTestApp> =>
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
    projectId,
    name,
    scope = "PROJECT",
    createdById = ME,
  }: {
    projectId: string;
    name: string;
    scope?: DashboardScope;
    createdById?: string;
  }) => {
    const made = await repositories.boards.createBoard({
      id: `board-${name}`,
      projectId,
      name,
      createdById,
      scope,
    });
    if (scope !== "ORGANIZATION") return made;
    return repositories.boards.updateBoard({
      projectId,
      dashboardId: made.id,
      data: { organizationId: ACME },
    });
  };
  /** The star rows a member holds, by board id, in the projects named. */
  const starRows = (userId: string, projectIds: readonly string[]) =>
    repositories.boards.findStarredBoardIdsInProjects({ userId, projectIds });
  return { repositories, appReading, board, starRows };
}

/** The library as a member reads it: each row's name and whether it shows a filled star. */
async function libraryStars(app: ReturnType<typeof createDashboardTestApp>, userId: string) {
  const rows = await app.findBoardsInOrganization({ organizationId: ACME, viewer: { userId } });
  return rows.map((row) => [row.name, row.isStarred]);
}

describe("stars in the organization's Dashboards library", () => {
  describe("given I starred one board and not another", () => {
    /** @scenario "All dashboards has a star column that says what is in the Dashboards sidebar" */
    it("marks the starred row and leaves the other unmarked", async () => {
      const { appReading, board } = acme();
      const app = appReading([SHOP, OPS]);
      const answerQuality = await board({ projectId: SHOP, name: "Answer quality" });
      await board({ projectId: SHOP, name: "Agent health" });

      await app.star({ projectId: SHOP, userId: ME, star: starOf(answerQuality.id) });

      await expect(libraryStars(app, ME)).resolves.toEqual([
        ["Answer quality", true],
        ["Agent health", false],
      ]);
    });
  });

  describe("when I star a board owned by Shop from the library", () => {
    /** @scenario "A star is stored once per member, area and board" */
    it("holds one Dashboards placement per board, oldest first, once", async () => {
      const { appReading, board, starRows } = acme();
      const app = appReading([SHOP, OPS]);
      const shared = await board({ projectId: SHOP, name: "Team spend", scope: "ORGANIZATION" });
      const other = await board({ projectId: SHOP, name: "Other" });
      const dashboards = { organizationId: ACME, viewer: { userId: ME } } as const;
      const place = { ...dashboards, sidebar: { area: "dashboards" } } as const;
      await app.addToSidebar({ ...place, dashboardIds: [other.id] });

      await app.addToSidebar({ ...place, dashboardIds: [shared.id] });
      await app.addToSidebar({ ...place, dashboardIds: [shared.id] });

      await expect(app.getSidebarPlacements(dashboards)).resolves.toEqual({
        sidebars: [
          { sidebar: { area: "dashboards" }, addedIds: [other.id, shared.id], removedIds: [] },
        ],
      });
      // The star is the owning project's row, so the older LLM Ops pins read the same star.
      await expect(starRows(ME, [SHOP])).resolves.toEqual([other.id, shared.id]);
      await expect(starRows(ME, [OPS])).resolves.toEqual([]);

      await app.removeFromSidebar({ ...place, dashboardId: shared.id });

      await expect(starRows(ME, [SHOP, OPS])).resolves.toEqual([other.id]);
      await expect(
        app.getSidebarPlacements({ ...dashboards, viewer: { userId: COLLEAGUE } }),
      ).resolves.toEqual({ sidebars: [] });
    });

    /** @scenario "A star is stored once per member, area and board" */
    it("refuses a Dashboards placement on a board I may not see, storing nothing", async () => {
      const { appReading, board, starRows } = acme();
      const app = appReading([SHOP, OPS]);
      const theirs = await board({
        projectId: SHOP,
        name: "Their own",
        scope: "PRIVATE",
        createdById: COLLEAGUE,
      });

      await expect(
        app.addToSidebar({
          organizationId: ACME,
          viewer: { userId: ME },
          sidebar: { area: "dashboards" },
          dashboardIds: [theirs.id],
        }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(starRows(ME, [SHOP, OPS])).resolves.toEqual([]);
    });

    /** @scenario "A star is stored once per member, area and board" */
    it("refuses a board I may not see as not found and stores nothing", async () => {
      const { appReading, board, starRows } = acme();
      const app = appReading([SHOP, OPS]);
      const theirs = await board({
        projectId: SHOP,
        name: "Their own",
        scope: "PRIVATE",
        createdById: COLLEAGUE,
      });

      await expect(
        app.star({ projectId: SHOP, userId: ME, star: starOf(theirs.id) }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
      await expect(starRows(ME, [SHOP, OPS])).resolves.toEqual([]);
    });

    /** @scenario "A star is stored once per member, area and board" */
    it("drops every member's star on a board that is deleted", async () => {
      const { appReading, board, starRows } = acme();
      const app = appReading([SHOP, OPS]);
      const doomed = await board({ projectId: SHOP, name: "Doomed", scope: "ORGANIZATION" });
      await app.star({ projectId: SHOP, userId: ME, star: starOf(doomed.id) });
      await app.star({ projectId: SHOP, userId: COLLEAGUE, star: starOf(doomed.id) });

      await app.deleteBoard({ projectId: SHOP, dashboardId: doomed.id, viewer: { userId: ME } });

      await expect(starRows(ME, [SHOP])).resolves.toEqual([]);
      await expect(starRows(COLLEAGUE, [SHOP])).resolves.toEqual([]);
    });
  });

  describe("given I starred an Organization board of Shop and the colleague starred nothing", () => {
    /** @scenario "Stars are mine alone" */
    it("marks it for me only, on a board I may only view, and changes nothing of the board", async () => {
      const { appReading, board } = acme();
      const viewOnly = appReading([SHOP, OPS], ["analytics:view"]);
      const colleague = appReading([SHOP]);
      const shared = await board({
        projectId: SHOP,
        name: "Answer quality",
        scope: "ORGANIZATION",
        createdById: COLLEAGUE,
      });
      const before = await viewOnly.getBoardInOrganization({
        organizationId: ACME,
        viewer: { userId: ME },
        dashboardId: shared.id,
      });

      await viewOnly.star({ projectId: SHOP, userId: ME, star: starOf(shared.id) });

      await expect(libraryStars(viewOnly, ME)).resolves.toEqual([["Answer quality", true]]);
      await expect(libraryStars(colleague, COLLEAGUE)).resolves.toEqual([
        ["Answer quality", false],
      ]);
      const after = await viewOnly.getBoardInOrganization({
        organizationId: ACME,
        viewer: { userId: ME },
        dashboardId: shared.id,
      });
      expect({ ...after, isStarred: before.isStarred }).toEqual(before);
    });
  });

  describe("given boards pinned in Shop and in Ops before v4, and a starred template", () => {
    /** @scenario "Boards starred before v4 show in the Dashboards sidebar" */
    it("marks the pinned boards I may still see, and lists no template", async () => {
      const { appReading, board, repositories } = acme();
      const app = appReading([SHOP, OPS]);
      const inShop = await board({ projectId: SHOP, name: "Shop pin" });
      const inOps = await board({ projectId: OPS, name: "Ops pin" });
      const gone = await board({
        projectId: OPS,
        name: "Made private",
        scope: "PRIVATE",
        createdById: COLLEAGUE,
      });
      // Written as the LLM Ops sidebar's pins were: straight to each owning project.
      for (const { projectId, id } of [inShop, inOps, gone]) {
        await repositories.boards.addStar({ projectId, userId: ME, star: starOf(id) });
      }
      await repositories.boards.addStar({
        projectId: SHOP,
        userId: ME,
        star: { kind: "template", templateId: "llm-costs" },
      });

      const rows = await app.findBoardsInOrganization({
        organizationId: ACME,
        viewer: { userId: ME },
      });

      expect(rows.filter((row) => row.isStarred).map((row) => row.name)).toEqual([
        "Shop pin",
        "Ops pin",
      ]);
    });
  });

  describe("given I starred an Organization board of Ops", () => {
    /** @scenario "A starred board I can no longer see leaves the Dashboards sidebar" */
    it("leaves it unmarked once I lose read access to Ops", async () => {
      const { appReading, board } = acme();
      const shared = await board({ projectId: OPS, name: "Ops for all", scope: "ORGANIZATION" });
      await appReading([SHOP, OPS]).star({ projectId: OPS, userId: ME, star: starOf(shared.id) });

      await expect(libraryStars(appReading([SHOP]), ME)).resolves.toEqual([["Ops for all", false]]);
    });

    /** @scenario "A starred board I can no longer see leaves the Dashboards sidebar" */
    it("lists it no more once its author makes it Only me", async () => {
      const { appReading, board, repositories } = acme();
      const app = appReading([SHOP, OPS]);
      const shared = await board({
        projectId: OPS,
        name: "Ops for all",
        scope: "ORGANIZATION",
        createdById: COLLEAGUE,
      });
      await app.star({ projectId: OPS, userId: ME, star: starOf(shared.id) });

      await repositories.boards.updateBoard({
        projectId: OPS,
        dashboardId: shared.id,
        data: { scope: "PRIVATE" },
      });

      await expect(libraryStars(app, ME)).resolves.toEqual([]);
    });
  });
});
