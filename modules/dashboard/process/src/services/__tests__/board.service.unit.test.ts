/**
 * The Dashboards area's boards and each member's stars on them, over the memory repositories
 * the Prisma ones are the twins of. Spec: dashboards-v2.feature.
 */
import { DashboardNotFoundError, MY_DASHBOARD_NAME } from "@langwatch/dashboard-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestAuthz,
  createDashboardTestProjects,
  DASHBOARDS_ROLLED_OUT,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryBoardRepository } from "../../repositories/memory/memory.board.repository.ts";
import { MemoryDashboardWidgetRepository } from "../../repositories/memory/memory.dashboard-widget.repository.ts";
import { MemoryDashboardDatabase } from "../../repositories/memory/memory.dashboard.database.ts";
import { MemoryDashboardRepository } from "../../repositories/memory/memory.dashboard.repository.ts";
import { BoardService } from "../board.service.ts";
import { DashboardAccessService } from "../dashboard-access.service.ts";
import { DashboardStarService } from "../dashboard-star.service.ts";

const PROJECT = "project_1";
const WIDGET = { name: "Usage", code: "export default () => null;", queries: [] };

function serviceWith({ projects = createDashboardTestProjects() } = {}) {
  const database = MemoryDashboardDatabase.create();
  const boards = MemoryBoardRepository.create({ database });
  const access = DashboardAccessService.create({
    repository: boards,
    projects,
    rollout: DASHBOARDS_ROLLED_OUT,
    authz: createDashboardTestAuthz(),
  });
  return {
    database,
    boards,
    reports: MemoryDashboardRepository.create({ database }),
    widgets: MemoryDashboardWidgetRepository.create({ database }),
    access,
    stars: DashboardStarService.create({ repository: boards, access }),
    service: BoardService.create({ repository: boards, access }),
  };
}

const board = (dashboardId: string) => ({ kind: "board" as const, dashboardId });
const template = (templateId: string) => ({ kind: "template" as const, templateId });
const listed = async (stars: DashboardStarService, userId: string) =>
  (await stars.listStarred({ projectId: PROJECT, userId })).map((entry) =>
    entry.kind === "board" ? entry.dashboard.id : `template:${entry.templateId}`,
  );
const codeOf = (call: Promise<unknown>) =>
  call.then(
    () => "<resolved>",
    (error: { code: string }) => error.code,
  );

describe("BoardService", () => {
  describe("given a member creates a board", () => {
    /** @scenario "AC156 No board is pinned unless the member pins it" */
    it("stars it for nobody, the creator included", async () => {
      const { service, stars } = serviceWith();

      const created = await service.createBoard({
        projectId: PROJECT,
        name: "Reports",
        createdById: "member-1",
      });

      expect({
        author: created.createdById,
        starred: await listed(stars, "member-1"),
        listed: (
          await service.findBoards({ projectId: PROJECT, viewer: { userId: "member-1" } })
        ).map(({ isStarred }) => isStarred),
      }).toEqual({ author: "member-1", starred: [], listed: [false] });
    });
  });

  describe("given a member's My dashboard is made", () => {
    const myDashboard = (service: BoardService) =>
      service.createBoard({ projectId: PROJECT, name: MY_DASHBOARD_NAME, createdById: "member-1" });

    /** @scenario "AC160b A member with no My dashboard gets one made, pinned for them" */
    it("stars it for its maker and for nobody else", async () => {
      const { service, stars } = serviceWith();

      const created = await myDashboard(service);

      expect({
        maker: await listed(stars, "member-1"),
        other: await listed(stars, "member-2"),
        listed: (
          await service.findBoards({ projectId: PROJECT, viewer: { userId: "member-1" } })
        ).map(({ isStarred }) => isStarred),
      }).toEqual({ maker: [created.id], other: [], listed: [true] });
    });

    /** @scenario "AC160c A member who unpins My dashboard keeps it unpinned" */
    it("keeps it unstarred once its maker unstars it", async () => {
      const { service, stars } = serviceWith();
      const created = await myDashboard(service);

      await stars.unstar({ projectId: PROJECT, userId: "member-1", star: board(created.id) });
      await service.findBoards({ projectId: PROJECT, viewer: { userId: "member-1" } });

      await expect(listed(stars, "member-1")).resolves.toEqual([]);
    });

    it("stars nobody when the board has no maker", async () => {
      const { service, stars } = serviceWith();

      await service.createBoard({ projectId: PROJECT, name: MY_DASHBOARD_NAME });

      await expect(listed(stars, "member-1")).resolves.toEqual([]);
    });

    /** @scenario "My dashboard can be renamed and stays the member's My dashboard" */
    it("marks it as its maker's, and a rename keeps the mark", async () => {
      const { service } = serviceWith();
      const created = await myDashboard(service);

      const renamed = await service.updateBoard({
        projectId: PROJECT,
        dashboardId: created.id,
        viewer: { userId: "member-1" },
        name: "Team pulse",
      });

      expect({ made: created.myDashboardOfUserId, renamed: renamed.myDashboardOfUserId }).toEqual({
        made: "member-1",
        renamed: "member-1",
      });
      const [listedBoard] = await service.findBoards({
        projectId: PROJECT,
        viewer: { userId: "member-1" },
      });
      expect(listedBoard).toMatchObject({ name: "Team pulse", myDashboardOfUserId: "member-1" });
    });

    /** @scenario "My dashboard can be renamed and stays the member's My dashboard" */
    it("marks no second board named My dashboard once the maker has one marked", async () => {
      const { service } = serviceWith();
      const first = await myDashboard(service);
      await service.updateBoard({
        projectId: PROJECT,
        dashboardId: first.id,
        viewer: { userId: "member-1" },
        name: "Team pulse",
      });

      const second = await myDashboard(service);

      expect(second.myDashboardOfUserId).toBeNull();
    });

    it("marks nothing on a board with another name or no maker", async () => {
      const { service } = serviceWith();

      const named = await service.createBoard({
        projectId: PROJECT,
        name: "Reports",
        createdById: "member-1",
      });
      const anonymous = await service.createBoard({ projectId: PROJECT, name: MY_DASHBOARD_NAME });

      expect([named.myDashboardOfUserId, anonymous.myDashboardOfUserId]).toEqual([null, null]);
    });
  });

  describe("given one member's stars", () => {
    /** @scenario "AC157 Pins are per member" */
    it("does not show them to another member", async () => {
      const { service, stars } = serviceWith();
      const created = await service.createBoard({ projectId: PROJECT, name: "Reports" });
      await stars.star({ projectId: PROJECT, userId: "a", star: board(created.id) });

      expect({
        a: await listed(stars, "a"),
        b: await listed(stars, "b"),
        forB: (await service.findBoards({ projectId: PROJECT, viewer: { userId: "b" } })).map(
          ({ isStarred }) => isStarred,
        ),
      }).toEqual({ a: [created.id], b: [], forB: [false] });
    });

    it("appends a star at the end and is idempotent", async () => {
      const { service, stars } = serviceWith();
      const first = await service.createBoard({ projectId: PROJECT, name: "One" });
      const second = await service.createBoard({ projectId: PROJECT, name: "Two" });
      const third = await service.createBoard({ projectId: PROJECT, name: "Three" });

      await stars.star({ projectId: PROJECT, userId: "a", star: board(first.id) });
      await stars.star({ projectId: PROJECT, userId: "a", star: board(third.id) });
      await stars.star({ projectId: PROJECT, userId: "a", star: board(second.id) });
      // Starring twice changes nothing.
      await stars.star({ projectId: PROJECT, userId: "a", star: board(third.id) });

      await expect(listed(stars, "a")).resolves.toEqual([first.id, third.id, second.id]);
    });

    /** @scenario "AC165 A pin can point at a From LangWatch board" */
    it("round-trips a template star without checking it against a list", async () => {
      const { stars } = serviceWith();

      await stars.star({ projectId: PROJECT, userId: "a", star: template("llm-costs") });
      await stars.star({ projectId: PROJECT, userId: "a", star: template("llm-costs") });

      await expect(listed(stars, "a")).resolves.toEqual(["template:llm-costs"]);
    });

    /** @scenario "AC165 A pin can point at a From LangWatch board" */
    it("lists boards and templates in the order they were starred", async () => {
      const { service, stars } = serviceWith();
      const created = await service.createBoard({ projectId: PROJECT, name: "One" });

      await stars.star({ projectId: PROJECT, userId: "a", star: template("t1") });
      await stars.star({ projectId: PROJECT, userId: "a", star: board(created.id) });

      await expect(listed(stars, "a")).resolves.toEqual(["template:t1", created.id]);
    });

    /** @scenario "AC155 Move up and Move down reorder the member's pins" */
    it("unstars a board or a template and reorders both kinds", async () => {
      const { service, stars } = serviceWith();
      const a = await service.createBoard({ projectId: PROJECT, name: "A" });
      const b = await service.createBoard({ projectId: PROJECT, name: "B" });
      for (const star of [board(a.id), board(b.id), template("t1")]) {
        await stars.star({ projectId: PROJECT, userId: "u", star });
      }

      await stars.unstar({ projectId: PROJECT, userId: "u", star: board(b.id) });
      await expect(listed(stars, "u")).resolves.toEqual([a.id, "template:t1"]);

      await stars.reorderStars({
        projectId: PROJECT,
        userId: "u",
        stars: [template("t1"), board(a.id)],
      });
      await expect(listed(stars, "u")).resolves.toEqual(["template:t1", a.id]);

      await stars.unstar({ projectId: PROJECT, userId: "u", star: template("t1") });
      await expect(listed(stars, "u")).resolves.toEqual([a.id]);
    });

    /** @scenario "AC26 Deleting a board removes it from every member's pins" */
    it("removes the board from every member's stars when it is deleted", async () => {
      const { service, stars } = serviceWith();
      const created = await service.createBoard({ projectId: PROJECT, name: "Shared" });
      await stars.star({ projectId: PROJECT, userId: "a", star: board(created.id) });
      await stars.star({ projectId: PROJECT, userId: "b", star: board(created.id) });

      await service.deleteBoard({ projectId: PROJECT, dashboardId: created.id });

      expect({ a: await listed(stars, "a"), b: await listed(stars, "b") }).toEqual({
        a: [],
        b: [],
      });
    });

    it("refuses a star on a board the project does not have", async () => {
      const { stars } = serviceWith();

      await expect(
        stars.star({ projectId: PROJECT, userId: "a", star: board("missing") }),
      ).rejects.toBeInstanceOf(DashboardNotFoundError);
    });
  });

  describe("given a mixed board, a board copied from Reports with no chart, and a Reports board", () => {
    const viewer = { userId: "member" };

    async function threeBoards() {
      const built = serviceWith();
      const { reports, widgets, stars, boards } = built;
      const mixed = await reports.createDashboard({
        id: "board_mixed",
        projectId: PROJECT,
        name: "Mixed",
        order: 0,
      });
      await reports.createGraph({
        id: "graph_1",
        projectId: PROJECT,
        name: "Latency",
        graph: { graphType: "line" },
        filters: {},
        dashboardId: mixed.id,
        layout: { gridColumn: 0, gridRow: 0, colSpan: 1, rowSpan: 1 },
      });
      const copied = await reports.createDashboard({
        id: "board_copied",
        projectId: PROJECT,
        name: "Copied",
        order: 1,
      });
      const legacy = await reports.createDashboard({
        id: "board_reports",
        projectId: PROJECT,
        name: "Reports",
        order: 2,
      });
      // The split copied both into DashboardsV2 under their ids.
      for (const { id, name } of [mixed, copied]) {
        await boards.createBoard({ id, projectId: PROJECT, name });
      }
      await widgets.createWidget({
        id: "widget_1",
        projectId: PROJECT,
        dashboardId: mixed.id,
        input: WIDGET,
      });
      await stars.star({ projectId: PROJECT, userId: viewer.userId, star: board(mixed.id) });
      return { ...built, mixed, copied, legacy };
    }

    const reportsIds = async (reports: MemoryDashboardRepository) =>
      (await reports.findAllDashboards({ projectId: PROJECT, graphKinds: ["builder"] })).map(
        ({ id }) => id,
      );

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("deletes the mixed board's Dashboards copy, its widget and stars, and keeps its Reports chart", async () => {
      const { service, reports, widgets, stars, mixed } = await threeBoards();

      await service.deleteBoard({ projectId: PROJECT, dashboardId: mixed.id, viewer });

      expect({
        opened: await codeOf(service.getBoard({ projectId: PROJECT, dashboardId: mixed.id })),
        widgets: await widgets.findAll({ projectId: PROJECT }),
        starred: await listed(stars, viewer.userId),
        reports: (await reportsIds(reports)).includes(mixed.id),
        graph: (await reports.findGraph({ projectId: PROJECT, graphId: "graph_1" }))?.dashboardId,
      }).toEqual({
        opened: "dashboard_not_found",
        widgets: [],
        starred: [],
        reports: true,
        graph: mixed.id,
      });
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("deletes the stale Reports copy of a board that holds no Reports chart", async () => {
      const { service, database, copied } = await threeBoards();
      const stored = () => database.dashboards.some((row) => row.id === copied.id);
      const before = stored();

      await service.deleteBoard({ projectId: PROJECT, dashboardId: copied.id, viewer });

      expect({ before, after: stored() }).toEqual({ before: true, after: false });
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("answers a delete of a board only Reports holds as not found, and keeps it", async () => {
      const { service, reports, legacy } = await threeBoards();

      expect({
        deleted: await codeOf(
          service.deleteBoard({ projectId: PROJECT, dashboardId: legacy.id, viewer }),
        ),
        reports: (await reportsIds(reports)).includes(legacy.id),
      }).toEqual({ deleted: "dashboard_not_found", reports: true });
    });
  });

  describe("given a board a key that names nobody made at Project in a team project", () => {
    it("opens it for a member without looking up the project", async () => {
      const directory = createDashboardTestProjects();
      const lookups: (readonly string[])[] = [];
      const projects = createApiFixture<ProjectApi>({
        ...directory,
        listNamesByIds: (input) => {
          lookups.push(input.projectIds);
          return directory.listNamesByIds(input);
        },
      });
      const { access, service } = serviceWith({ projects });
      const made = await service.createBoard({
        projectId: PROJECT,
        name: "Key's",
        createdByApiKeyId: "key-1",
      });
      lookups.length = 0;

      const opened = await access.getWritable({
        projectId: PROJECT,
        dashboardId: made.id,
        viewer: { userId: "member-1" },
      });

      expect({ opened: opened.id, scope: opened.scope, lookups }).toEqual({
        opened: made.id,
        scope: "PROJECT",
        lookups: [],
      });
    });
  });

  describe("given a key that names nobody in a personal project", () => {
    const OWNER = "owner";
    const KEY = "key-1";

    async function personalBoards() {
      const projects = createDashboardTestProjects({ personalOwners: { [PROJECT]: OWNER } });
      const world = serviceWith({ projects });
      const owners = await world.service.createBoard({
        projectId: PROJECT,
        name: "Owner's",
        createdById: OWNER,
      });
      const keys = await world.service.createBoard({
        projectId: PROJECT,
        name: "Key's",
        createdByApiKeyId: KEY,
      });
      return { ...world, owners, keys };
    }

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("records the key on the board it makes, naming no author", async () => {
      const { owners, keys } = await personalBoards();

      expect({
        owners: [owners.scope, owners.createdById, owners.createdByApiKeyId],
        keys: [keys.scope, keys.createdById, keys.createdByApiKeyId],
      }).toEqual({ owners: ["PRIVATE", OWNER, null], keys: ["PRIVATE", null, KEY] });
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("lets the owner list, open and rename the key's board as the project's owner", async () => {
      const { service, keys } = await personalBoards();
      const asOwner = { projectId: PROJECT, viewer: { userId: OWNER } };

      const listed = await service.findBoards(asOwner);
      const opened = await service.getBoard({ ...asOwner, dashboardId: keys.id });
      const renamed = await service.updateBoard({
        ...asOwner,
        dashboardId: keys.id,
        name: "Spend",
      });

      expect({
        listed: listed.map(({ id, createdById }) => [id, createdById]),
        opened: [opened.id, opened.createdById],
        renamed: renamed.name,
      }).toEqual({
        listed: expect.arrayContaining([[keys.id, null]]),
        opened: [keys.id, null],
        renamed: "Spend",
      });
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("records no key on a board a person's own key makes", async () => {
      const { service } = serviceWith();

      const made = await service.createBoard({
        projectId: PROJECT,
        name: "Mine",
        createdById: "member-1",
        createdByApiKeyId: KEY,
      });

      expect(made.createdByApiKeyId).toBeNull();
    });

    /** @scenario "A key that names nobody never reaches my Only me boards in my personal project" */
    it("lists, opens, renames and deletes only the board the key made", async () => {
      const { service, owners, keys } = await personalBoards();
      const asKey = { projectId: PROJECT, apiKeyId: KEY };

      const listed = await service.findBoards(asKey);
      const refused = await Promise.all([
        codeOf(service.getBoard({ ...asKey, dashboardId: owners.id })),
        codeOf(service.updateBoard({ ...asKey, dashboardId: owners.id, name: "Taken" })),
        codeOf(service.deleteBoard({ ...asKey, dashboardId: owners.id })),
      ]);
      const renamed = await service.updateBoard({ ...asKey, dashboardId: keys.id, name: "Spend" });

      expect({
        listed: listed.map(({ id }) => id),
        refused,
        renamed: renamed.name,
      }).toEqual({
        listed: [keys.id],
        refused: ["dashboard_not_found", "dashboard_not_found", "dashboard_not_found"],
        renamed: "Spend",
      });
    });

    /** @scenario "A key that names nobody reaches only the boards it made, not another key's" */
    it("hides every board but its own from a key, both from another member, none from the owner", async () => {
      const { access, owners, keys } = await personalBoards();

      const hiddenFrom = async (reader: { apiKeyId?: string; viewer?: { userId: string } }) =>
        [...(await access.findHiddenBoardIds({ projectId: PROJECT, ...reader }))].toSorted();

      expect({
        key: await hiddenFrom({ apiKeyId: KEY }),
        otherKey: await hiddenFrom({ apiKeyId: "key-2" }),
        otherMember: await hiddenFrom({ viewer: { userId: "member-2" } }),
        owner: await hiddenFrom({ viewer: { userId: OWNER } }),
      }).toEqual({
        key: [owners.id],
        otherKey: [owners.id, keys.id].toSorted(),
        otherMember: [owners.id, keys.id].toSorted(),
        owner: [],
      });
    });
  });
});
