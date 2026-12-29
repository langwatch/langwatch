/**
 * @vitest-environment node
 * Dashboards boards, stars, widget default size and deletes on memory and Postgres; no delete
 * reaches Reports.
 * @see specs/dashboards-v2.feature
 */
import { randomUUID } from "node:crypto";

import {
  type DashboardDataFrom,
  DashboardNotFoundError,
  type DashboardStar,
} from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import type { BoardReach } from "../board.repository.ts";
import {
  database,
  databaseUrl,
  id,
  memoryBackend,
  postgresBackend,
  WIDGET_INPUT,
  type DashboardBackend,
} from "./dashboard-repository.fixture.ts";

const LAYOUT = { gridColumn: 0, gridRow: 0, colSpan: 1, rowSpan: 1 };

const boardStar = (dashboardId: string): DashboardStar => ({ kind: "board", dashboardId });

/** Each Data from kind stored and read back alike, on any backend. */
function dataFromCases(backend: DashboardBackend): void {
  describe("when a board's Data from is set", () => {
    /** @scenario "The memory and Postgres dashboard repositories answer alike" */
    it("stores each kind, at creation or after, and every read answers it unchanged", async () => {
      const boards = backend.boards();
      const projectId = backend.projectId();
      const kinds: DashboardDataFrom[] = [
        { kind: "all" },
        { kind: "project", projectId: backend.otherProjectId() },
        { kind: "coding-agents", userId: "author" },
        { kind: "gateway" },
        { kind: "governance" },
      ];
      const made: (DashboardDataFrom | null | undefined)[] = [];
      const set: [string, DashboardDataFrom | null | undefined][] = [];
      for (const dataFrom of kinds) {
        const name = `Reads ${dataFrom.kind}`;
        const born = await boards.createBoard({ id: id("dash"), projectId, name, dataFrom });
        made.push(born.dataFrom);
        const later = await boards.createBoard({ id: id("dash"), projectId, name });
        const updated = await boards.updateBoard({
          projectId,
          dashboardId: later.id,
          data: { dataFrom },
        });
        set.push([updated.id, updated.dataFrom]);
      }
      const ids = set.map(([dashboardId]) => dashboardId);
      const dataFromOf = (rows: readonly { id: string; dataFrom?: unknown }[]) =>
        ids.map((dashboardId) => rows.find((row) => row.id === dashboardId)?.dataFrom);

      expect({
        made,
        updated: set.map(([, dataFrom]) => dataFrom),
        byIds: dataFromOf(await boards.findBoardsByIds({ projectId, dashboardIds: ids })),
        listed: dataFromOf(await boards.findBoards({ projectId })),
        inProjects: dataFromOf(await boards.findBoardsInProjects({ projectIds: [projectId] })),
      }).toEqual({ made: kinds, updated: kinds, byIds: kinds, listed: kinds, inProjects: kinds });
    });
  });
}

function contractCases(backend: DashboardBackend): void {
  const board = async (name = "Board", projectId = backend.projectId()) =>
    backend.boards().createBoard({ id: id("dash"), projectId, name, createdById: "author" });

  const widget = (dashboardId?: string) =>
    backend.widgets().createWidget({
      id: id("widget"),
      projectId: backend.projectId(),
      ...(dashboardId === undefined ? {} : { dashboardId }),
      input: WIDGET_INPUT,
    });

  describe("when the project holds nothing", () => {
    /** @scenario "The memory and Postgres dashboard repositories answer alike" */
    it("answers every read with absence and refuses every write", async () => {
      const boards = backend.boards();
      const absent = { projectId: backend.projectId(), dashboardId: "dash_absent" };

      await expect(boards.findBoards({ projectId: backend.projectId() })).resolves.toEqual([]);
      await expect(
        boards.findBoardsByIds({ projectId: backend.projectId(), dashboardIds: ["dash_absent"] }),
      ).resolves.toEqual([]);
      await expect(boards.updateBoard({ ...absent, data: { name: "Renamed" } })).rejects.toThrow(
        Error,
      );
      await expect(boards.deleteBoard(absent)).rejects.toThrow(DashboardNotFoundError);
    });
  });

  describe("when boards are read across projects", () => {
    /** @scenario "The memory and Postgres dashboard repositories answer alike" */
    it("answers every board the named projects own and none of another project", async () => {
      const boards = backend.boards();
      const own = await board("Own");
      const theirs = await board("Theirs", backend.otherProjectId());

      const both = await boards.findBoardsInProjects({
        projectIds: [backend.projectId(), backend.otherProjectId()],
      });
      const onlyOwn = await boards.findBoardsInProjects({ projectIds: [backend.projectId()] });

      expect(both.map((found) => found.id)).toEqual(expect.arrayContaining([own.id, theirs.id]));
      expect(onlyOwn.map((found) => found.id)).toContain(own.id);
      expect(onlyOwn.map((found) => found.id)).not.toContain(theirs.id);
      await expect(boards.findBoardsInProjects({ projectIds: [] })).resolves.toEqual([]);
    });
  });

  describe("when a board is marked as a member's My dashboard", () => {
    /** @scenario "My dashboard can be renamed and stays the member's My dashboard" */
    it("stores the mark, keeps it through a rename and reads it back on every read", async () => {
      const boards = backend.boards();
      const plain = await board("Plain");
      const projectId = backend.projectId();
      const mine = await boards.createBoard({
        id: id("dash"),
        projectId,
        name: "My dashboard",
        createdById: "author",
        myDashboardOfUserId: "author",
      });
      const marked = await boards.updateBoard({
        projectId,
        dashboardId: plain.id,
        data: { myDashboardOfUserId: "other" },
      });
      await boards.updateBoard({ projectId, dashboardId: mine.id, data: { name: "Team pulse" } });

      const listed = await boards.findBoards({ projectId });
      expect({
        made: mine.myDashboardOfUserId,
        marked: marked.myDashboardOfUserId,
        listed: listed.map(({ name, myDashboardOfUserId }) => [name, myDashboardOfUserId]),
      }).toEqual({
        made: "author",
        marked: "other",
        listed: expect.arrayContaining([
          ["Plain", "other"],
          ["Team pulse", "author"],
        ]),
      });
    });
  });

  dataFromCases(backend);

  describe("when a widget is placed on a board the project does not own", () => {
    /** @scenario "The memory and Postgres dashboard repositories answer alike" */
    it("refuses it as a missing board", async () => {
      const foreign = await board("Theirs", backend.otherProjectId());

      await expect(widget("dash_absent")).rejects.toThrow(DashboardNotFoundError);
      await expect(widget(foreign.id)).rejects.toThrow(DashboardNotFoundError);
    });

    it("refuses to move a widget onto it as a missing board", async () => {
      const foreign = await board("Theirs", backend.otherProjectId());
      const placed = await widget();
      const assign = (dashboardId: string) =>
        backend
          .widgets()
          .assignToDashboard({ id: placed.id, projectId: backend.projectId(), dashboardId });

      await expect(assign("dash_absent")).rejects.toThrow(DashboardNotFoundError);
      await expect(assign(foreign.id)).rejects.toThrow(DashboardNotFoundError);
    });
  });

  describe("when a widget is created without a size", () => {
    /** @scenario "A dashboard widget created without a size lands four columns by five board rows" */
    it("stores it four columns by five board rows", async () => {
      const created = await widget((await board()).id);

      const stored = await backend
        .widgets()
        .getById({ id: created.id, projectId: backend.projectId() });

      // Literal on purpose: a constant-derived expectation would follow a regression.
      expect({ colSpan: stored.colSpan, rowSpan: stored.rowSpan }).toEqual({
        colSpan: 4,
        rowSpan: 5,
      });
    });
  });

  describe("when boards are written", () => {
    /** @scenario "AC170 Scope: a new board starts at Project and My dashboard at Only me" */
    it("stores a new board at the scope Project unless one is named", async () => {
      const boards = backend.boards();
      const plain = await boards.createBoard({
        id: id("dash"),
        projectId: backend.projectId(),
        name: "Plain",
      });
      const mine = await boards.createBoard({
        id: id("dash"),
        projectId: backend.projectId(),
        name: "Mine",
        createdById: "u",
        scope: "PRIVATE",
      });

      expect(plain).toMatchObject({
        scope: "PROJECT",
        organizationId: null,
        createdById: null,
        description: null,
        order: 0,
      });
      expect(mine).toMatchObject({ scope: "PRIVATE", createdById: "u" });
    });

    it("edits the fields it was given and reads the board back by id", async () => {
      const boards = backend.boards();
      const created = await board("First");

      await expect(
        boards.updateBoard({
          projectId: backend.projectId(),
          dashboardId: created.id,
          data: { name: "Renamed", description: "Spend by model" },
        }),
      ).resolves.toMatchObject({ id: created.id, name: "Renamed", description: "Spend by model" });
      await expect(
        boards.findBoardsByIds({
          projectId: backend.projectId(),
          dashboardIds: [created.id, "dash_absent"],
        }),
      ).resolves.toMatchObject([{ id: created.id, name: "Renamed" }]);
    });

    /** @scenario "A dashboard is stored with no product and read back with none" */
    it("keeps a board with no product apart from one that names none", async () => {
      const boards = backend.boards();
      const made = await boards.createBoard({
        id: id("dash"),
        projectId: backend.projectId(),
        name: "My week",
        createdById: "author",
        scope: "PRIVATE",
        homeProduct: null,
      });
      const plain = await board("Plain");

      const renamed = await boards.updateBoard({
        projectId: backend.projectId(),
        dashboardId: made.id,
        data: { name: "My quarter" },
      });
      const listed = await boards.findBoards({ projectId: backend.projectId() });

      expect([made.homeProduct, renamed.homeProduct]).toEqual([null, null]);
      expect(new Map(listed.map((row) => [row.id, row.homeProduct]))).toEqual(
        new Map([
          [made.id, null],
          [plain.id, "llm-ops"],
        ]),
      );
    });

    /** @scenario "A board made before home products is homed in LLM Ops" */
    it("homes a board in LLM Ops unless one is named, and rehomes it on update", async () => {
      const boards = backend.boards();
      const plain = await board("Plain");
      const gateway = await boards.createBoard({
        id: id("dash"),
        projectId: backend.projectId(),
        name: "Spend",
        createdById: "author",
        scope: "ORGANIZATION",
        homeProduct: "gateway",
      });

      const moved = await boards.updateBoard({
        projectId: backend.projectId(),
        dashboardId: plain.id,
        data: { homeProduct: "governance" },
      });
      const listed = await boards.findBoards({ projectId: backend.projectId() });

      expect([plain.homeProduct, gateway.homeProduct, moved.homeProduct]).toEqual([
        "llm-ops",
        "gateway",
        "governance",
      ]);
      expect(new Map(listed.map((row) => [row.id, row.homeProduct]))).toEqual(
        new Map([
          [plain.id, "governance"],
          [gateway.id, "gateway"],
        ]),
      );
    });

    /** @scenario "A board made before home products is homed in LLM Ops" */
    it("lists a starred board without its home, as star lists always have", async () => {
      const boards = backend.boards();
      const starredBoard = await board("Starred");
      await boards.addStar({
        projectId: backend.projectId(),
        userId: "u",
        star: boardStar(starredBoard.id),
      });

      const rows = await boards.findStarred({ projectId: backend.projectId(), userId: "u" });
      const dashboards = rows.flatMap((row) => (row.kind === "board" ? [row.dashboard] : []));

      expect(dashboards.map(({ id: starredId }) => starredId)).toEqual([starredBoard.id]);
      expect(dashboards.some((dashboard) => "homeProduct" in dashboard)).toBe(false);
    });

    it("counts the widgets placed on each board, and no unplaced one", async () => {
      const [withWidgets, empty] = [await board("Widgets"), await board("Empty")];
      await widget(withWidgets.id);
      await widget(withWidgets.id);
      await widget();

      const listed = await backend.boards().findBoards({ projectId: backend.projectId() });

      expect(new Map(listed.map((row) => [row.id, row.graphCount]))).toEqual(
        new Map([
          [withWidgets.id, 2],
          [empty.id, 0],
        ]),
      );
    });
  });

  describe("when another project of the organization shares a board", () => {
    let archived = false;
    const reach = (): BoardReach => ({
      projectId: backend.projectId(),
      organization: {
        organizationId: backend.organizationId(),
        liveProjectIds: archived
          ? [backend.projectId()]
          : [backend.projectId(), backend.otherProjectId()],
      },
    });
    const shared = async (name = "Shared") => {
      archived = false;
      const created = await board(name, backend.otherProjectId());
      return backend.boards().updateBoard({
        projectId: backend.otherProjectId(),
        dashboardId: created.id,
        data: { scope: "ORGANIZATION", organizationId: backend.organizationId() },
      });
    };

    /** @scenario "AC172 Scope: an Organization board is listed in every project of its organization" */
    it("lists it after the project's own boards, with the widgets its owner stored", async () => {
      const own = await board("Own");
      const sharedBoard = await shared();
      await backend.widgets().createWidget({
        id: id("widget"),
        projectId: backend.otherProjectId(),
        dashboardId: sharedBoard.id,
        input: WIDGET_INPUT,
      });

      const listed = await backend.boards().findBoards(reach());

      expect(listed.map((row) => [row.id, row.graphCount])).toEqual([
        [own.id, 0],
        [sharedBoard.id, 1],
      ]);
      expect(listed[1]).toMatchObject({
        scope: "ORGANIZATION",
        projectId: backend.otherProjectId(),
      });
    });

    /** @scenario "AC172 Scope: an Organization board is listed in every project of its organization" */
    it("finds it among ids, and nothing without the organization or from another", async () => {
      const boards = backend.boards();
      const sharedBoard = await shared();
      const elsewhere: BoardReach = {
        projectId: backend.projectId(),
        organization: {
          organizationId: "org_elsewhere",
          liveProjectIds: [backend.projectId(), backend.otherProjectId()],
        },
      };

      const found = await boards.findBoardsByIds({ ...reach(), dashboardIds: [sharedBoard.id] });

      expect(found.map((row) => row.id)).toEqual([sharedBoard.id]);
      for (const other of [{ projectId: backend.projectId() }, elsewhere]) {
        await expect(boards.findBoards(other)).resolves.toEqual([]);
        await expect(
          boards.findBoardsByIds({ ...other, dashboardIds: [sharedBoard.id] }),
        ).resolves.toEqual([]);
      }
    });

    /** @scenario "AC172 Scope: an Organization board is listed in every project of its organization" */
    it("never reaches a board of another project that is not set to Organization", async () => {
      const boards = backend.boards();
      const sharedBoard = await shared();
      await boards.updateBoard({
        projectId: backend.otherProjectId(),
        dashboardId: sharedBoard.id,
        data: { scope: "PROJECT" },
      });

      await expect(boards.findBoards(reach())).resolves.toEqual([]);
      await expect(
        boards.findBoardsByIds({ ...reach(), dashboardIds: [sharedBoard.id] }),
      ).resolves.toEqual([]);
    });

    /** @scenario "AC188 Scope: an Organization board of an archived project is listed nowhere" */
    it("stops reaching it by list and among ids once its project is not among the live ones", async () => {
      const boards = backend.boards();
      const own = await board("Own");
      const sharedBoard = await shared();
      archived = true;

      expect({
        listed: (await boards.findBoards(reach())).map((row) => row.id),
        among: await boards.findBoardsByIds({ ...reach(), dashboardIds: [sharedBoard.id] }),
      }).toEqual({ listed: [own.id], among: [] });
    });

    /** @scenario "AC188 Scope: an Organization board of an archived project is listed nowhere" */
    it("still reaches it from the archived project that owns it", async () => {
      const sharedBoard = await shared();
      const home: BoardReach = {
        projectId: backend.otherProjectId(),
        organization: { organizationId: backend.organizationId(), liveProjectIds: [] },
      };

      const listed = await backend.boards().findBoards(home);

      expect(listed.map((row) => row.id)).toEqual([sharedBoard.id]);
    });

    /** @scenario "AC173 Scope: an Organization board is read-only outside the project that owns it" */
    it("refuses a write that names it from the project that does not own it", async () => {
      const boards = backend.boards();
      const sharedBoard = await shared();
      const stolen = { projectId: backend.projectId(), dashboardId: sharedBoard.id };

      await expect(boards.updateBoard({ ...stolen, data: { name: "Stolen" } })).rejects.toThrow(
        Error,
      );
      await expect(boards.deleteBoard(stolen)).rejects.toThrow(Error);
      await expect(
        boards.findBoardsByIds({ ...reach(), dashboardIds: [sharedBoard.id] }),
      ).resolves.toHaveLength(1);
    });

    /** @scenario "AC176 Scope: a narrower scope keeps other members' pins" */
    it("keeps one star under the owning project, listed in each project that shares it", async () => {
      const boards = backend.boards();
      const own = await board("Own");
      const sharedBoard = await shared();
      const owner = backend.otherProjectId();
      await boards.addStar({
        projectId: backend.projectId(),
        userId: "u",
        star: boardStar(own.id),
      });
      await boards.addStar({
        projectId: owner,
        userId: "u",
        star: boardStar(sharedBoard.id),
        listedInProjectId: backend.projectId(),
      });

      const listed = await boards.findStarred({
        projectId: backend.projectId(),
        userId: "u",
        sharedProjectIds: [owner],
      });

      expect(listed.map((row) => (row.kind === "board" ? row.dashboard.id : row.kind))).toEqual([
        own.id,
        sharedBoard.id,
      ]);
      await expect(
        boards.findStarredDashboardIds({ projectId: owner, userId: "u" }),
      ).resolves.toEqual([sharedBoard.id]);
      await expect(
        boards.findStarred({ projectId: backend.projectId(), userId: "u" }),
      ).resolves.toHaveLength(1);
    });

    /** @scenario "AC176 Scope: a narrower scope keeps other members' pins" */
    it("reorders a shared board's star with the project's own", async () => {
      const boards = backend.boards();
      const own = await board("Own");
      const sharedBoard = await shared();
      const owner = backend.otherProjectId();
      const stars = [own, sharedBoard].map((row) => boardStar(row.id));
      await boards.addStar({ projectId: backend.projectId(), userId: "u", star: stars[0]! });
      await boards.addStar({
        projectId: owner,
        userId: "u",
        star: stars[1]!,
        listedInProjectId: backend.projectId(),
      });
      const mine = { projectId: backend.projectId(), userId: "u", sharedProjectIds: [owner] };

      await boards.reorderStars({ ...mine, stars: stars.toReversed() });

      await expect(boards.findStarredDashboardIds(mine)).resolves.toEqual([sharedBoard.id, own.id]);
    });

    /** @scenario "AC188 Scope: an Organization board of an archived project is listed nowhere" */
    it("leaves a star on it out of a list whose shared projects do not name its owner", async () => {
      const boards = backend.boards();
      const own = await board("Own");
      const sharedBoard = await shared();
      const owner = backend.otherProjectId();
      await boards.addStar({
        projectId: backend.projectId(),
        userId: "u",
        star: boardStar(own.id),
      });
      await boards.addStar({
        projectId: owner,
        userId: "u",
        star: boardStar(sharedBoard.id),
        listedInProjectId: backend.projectId(),
      });
      const mine = { projectId: backend.projectId(), userId: "u", sharedProjectIds: [] };

      const starred = await boards.findStarred(mine);

      expect({
        starred: starred.map((row) => (row.kind === "board" ? row.dashboard.id : row.kind)),
        ids: await boards.findStarredDashboardIds(mine),
        atHome: await boards.findStarredDashboardIds({ projectId: owner, userId: "u" }),
      }).toEqual({ starred: [own.id], ids: [own.id], atHome: [sharedBoard.id] });
    });

    /** @scenario "AC179 Scope change: it asks first only when someone loses the board" */
    it("counts the members other than one who starred a board", async () => {
      const boards = backend.boards();
      const created = await board();
      for (const userId of ["author", "v", "w"]) {
        await boards.addStar({
          projectId: backend.projectId(),
          userId,
          star: boardStar(created.id),
        });
      }

      await expect(
        boards.countOtherStars({
          projectId: backend.projectId(),
          dashboardId: created.id,
          userId: "author",
        }),
      ).resolves.toBe(2);
    });
  });

  describe("when a member stars boards", () => {
    const starred = (userId: string) =>
      backend
        .boards()
        .findStarred({ projectId: backend.projectId(), userId })
        .then((rows) =>
          rows.map((row) =>
            row.kind === "board" ? row.dashboard.id : `template:${row.templateId}`,
          ),
        );
    const star = (userId: string, dashboardId: string) =>
      backend
        .boards()
        .addStar({ projectId: backend.projectId(), userId, star: boardStar(dashboardId) });
    const starTemplate = (userId: string, templateId: string) =>
      backend.boards().addStar({
        projectId: backend.projectId(),
        userId,
        star: { kind: "template", templateId },
      });

    /** @scenario "The memory and Postgres dashboard repositories answer alike" */
    it("appends each star after the last and ignores a repeat", async () => {
      const [a, b, c] = [await board("A"), await board("B"), await board("C")];

      await star("u", c.id);
      await star("u", a.id);
      await star("u", c.id);
      await star("u", b.id);

      await expect(starred("u")).resolves.toEqual([c.id, a.id, b.id]);
    });

    it("keeps one member's stars apart from another's, and in this project only", async () => {
      const a = await board();

      await star("u", a.id);

      await expect(starred("u")).resolves.toEqual([a.id]);
      await expect(starred("v")).resolves.toEqual([]);
      await expect(
        backend
          .boards()
          .findStarredDashboardIds({ projectId: backend.otherProjectId(), userId: "u" }),
      ).resolves.toEqual([]);
    });

    it("removes a star and leaves the others in order", async () => {
      const [a, b, c] = [await board("A"), await board("B"), await board("C")];
      for (const row of [a, b, c]) await star("u", row.id);

      await backend.boards().removeStar({
        projectId: backend.projectId(),
        userId: "u",
        star: boardStar(b.id),
      });

      await expect(starred("u")).resolves.toEqual([a.id, c.id]);
    });

    it("reorders template and board stars together, leaving another member's alone", async () => {
      const [a, b] = [await board("A"), await board("B")];
      await star("u", a.id);
      await starTemplate("u", "t1");
      await star("u", b.id);
      await star("other", a.id);

      await backend.boards().reorderStars({
        projectId: backend.projectId(),
        userId: "u",
        stars: [boardStar(b.id), { kind: "template", templateId: "t1" }, boardStar(a.id)],
      });

      await expect(starred("u")).resolves.toEqual([b.id, "template:t1", a.id]);
      await expect(starred("other")).resolves.toEqual([a.id]);
    });

    it("keeps template stars out of the starred board ids and removes one alone", async () => {
      const a = await board();
      await star("u", a.id);
      await starTemplate("u", "llm-costs");
      await starTemplate("u", "llm-costs");

      await expect(starred("u")).resolves.toEqual([a.id, "template:llm-costs"]);
      await expect(
        backend.boards().findStarredDashboardIds({ projectId: backend.projectId(), userId: "u" }),
      ).resolves.toEqual([a.id]);

      await backend.boards().removeStar({
        projectId: backend.projectId(),
        userId: "u",
        star: { kind: "template", templateId: "llm-costs" },
      });

      await expect(starred("u")).resolves.toEqual([a.id]);
    });

    it("reads the member's starred boards in the projects named, once each, and no template", async () => {
      const own = await board("Own");
      const other = await board("Other", backend.otherProjectId());
      await star("u", own.id);
      await star("u", own.id);
      await backend.boards().addStar({
        projectId: backend.otherProjectId(),
        userId: "u",
        star: boardStar(other.id),
      });
      await starTemplate("u", "llm-costs");
      await star("v", own.id);
      const read = (projectIds: readonly string[]) =>
        backend.boards().findStarredBoardIdsInProjects({ userId: "u", projectIds });

      await expect(read([backend.projectId(), backend.otherProjectId()])).resolves.toEqual(
        expect.arrayContaining([own.id, other.id]),
      );
      await expect(read([backend.projectId(), backend.otherProjectId()])).resolves.toHaveLength(2);
      await expect(read([backend.otherProjectId()])).resolves.toEqual([other.id]);
      await expect(read([])).resolves.toEqual([]);
    });

    /** @scenario "Boards I added list oldest first, and I can drag them" */
    it("reads the member's stars oldest first, across the projects named", async () => {
      const first = await board("First", backend.otherProjectId());
      const second = await board("Second");
      const third = await board("Third", backend.otherProjectId());
      await backend.boards().addStar({
        projectId: backend.otherProjectId(),
        userId: "u",
        star: boardStar(first.id),
      });
      await star("u", second.id);
      await backend.boards().addStar({
        projectId: backend.otherProjectId(),
        userId: "u",
        star: boardStar(third.id),
      });

      await expect(
        backend.boards().findStarredBoardIdsInProjects({
          userId: "u",
          projectIds: [backend.projectId(), backend.otherProjectId()],
        }),
      ).resolves.toEqual([first.id, second.id, third.id]);
    });
  });

  describe("when a member orders a product sidebar", () => {
    /** @scenario "The sidebar order is stored per member, organization and product" */
    it("keeps one order per member, organization and product, replaced on each save", async () => {
      const boards = backend.boards();
      const key = {
        userId: id("user"),
        organizationId: id("org"),
        homeProduct: "llm-ops" as const,
      };

      await expect(boards.findSidebarOrder(key)).resolves.toEqual([]);
      await boards.setSidebarOrder({ ...key, dashboardIds: ["b", "a"] });
      await boards.setSidebarOrder({ ...key, dashboardIds: ["c", "b", "a"] });

      await expect(boards.findSidebarOrder(key)).resolves.toEqual(["c", "b", "a"]);
      await expect(boards.findSidebarOrder({ ...key, homeProduct: "gateway" })).resolves.toEqual(
        [],
      );
      await expect(boards.findSidebarOrder({ ...key, userId: id("user") })).resolves.toEqual([]);
      await expect(boards.findSidebarOrder({ ...key, organizationId: id("org") })).resolves.toEqual(
        [],
      );
    });
  });

  describe("when a member places boards on product sidebars", () => {
    /** @scenario "My additions and removals are stored per member, organization and area" */
    it("keeps the last placement per member, organization, sidebar and board", async () => {
      const boards = backend.boards();
      const key = { userId: id("user"), organizationId: id("org") };
      const shop = { area: "llm-ops" as const, projectId: id("project") };
      const ops = { area: "llm-ops" as const, projectId: id("project") };
      const codingAgents = { area: "me" as const };

      await expect(boards.findSidebarPlacements(key)).resolves.toEqual([]);
      await boards.placeOnSidebar({
        ...key,
        sidebar: codingAgents,
        dashboardIds: ["a", "b"],
        placement: "added",
      });
      await boards.placeOnSidebar({
        ...key,
        sidebar: codingAgents,
        dashboardIds: ["b", "c"],
        placement: "removed",
      });
      await boards.placeOnSidebar({
        ...key,
        sidebar: shop,
        dashboardIds: ["a"],
        placement: "removed",
      });
      await boards.placeOnSidebar({
        ...key,
        sidebar: ops,
        dashboardIds: ["a"],
        placement: "added",
      });

      const rows = await boards.findSidebarPlacements(key);
      expect(rows.toSorted((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)))).toEqual(
        [
          { sidebar: codingAgents, dashboardId: "a", placement: "added" },
          { sidebar: codingAgents, dashboardId: "b", placement: "removed" },
          { sidebar: codingAgents, dashboardId: "c", placement: "removed" },
          { sidebar: shop, dashboardId: "a", placement: "removed" },
          { sidebar: ops, dashboardId: "a", placement: "added" },
        ].toSorted((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
      );
      for (const other of [
        { ...key, userId: id("user") },
        { ...key, organizationId: id("org") },
      ]) {
        await expect(boards.findSidebarPlacements(other)).resolves.toEqual([]);
      }
    });

    /** @scenario "Boards I added list oldest first, and I can drag them" */
    it("reads the oldest placement first, a repeat keeping its place", async () => {
      const boards = backend.boards();
      const key = { userId: id("user"), organizationId: id("org") };
      const gateway = { area: "gateway" as const };
      const add = (dashboardIds: string[]) =>
        boards.placeOnSidebar({ ...key, sidebar: gateway, dashboardIds, placement: "added" });

      await add(["first"]);
      await add(["second"]);
      await add(["first"]);
      await add(["third"]);

      const rows = await boards.findSidebarPlacements(key);
      expect(rows.map((row) => row.dashboardId)).toEqual(["first", "second", "third"]);
    });
  });

  describe("when a board is deleted from the Dashboards area", () => {
    const projectId = () => backend.projectId();
    const reportsBoard = async (name: string, boardId = id("dash")) => {
      const created = await backend
        .dashboards()
        .createDashboard({ id: boardId, projectId: projectId(), name, order: 0 });
      const graph = await backend.dashboards().createGraph({
        id: id("graph"),
        projectId: projectId(),
        name: "Latency",
        graph: { type: "line" },
        filters: {},
        dashboardId: created.id,
        layout: LAYOUT,
      });
      return { board: created, graph };
    };
    /** The same board in both areas under one id, as the split copied a mixed one. */
    const mixedBoard = async () => {
      const reports = await reportsBoard("Mixed");
      await backend
        .boards()
        .createBoard({ id: reports.board.id, projectId: projectId(), name: "Mixed" });
      await backend.seedStaleCopy({
        id: id("widget"),
        projectId: projectId(),
        dashboardId: reports.board.id,
      });
      return reports;
    };
    const reportsArea = async () => ({
      boards: (
        await backend
          .dashboards()
          .findAllDashboards({ projectId: projectId(), graphKinds: ["builder"] })
      ).map((row) => [row.id, row.graphCount]),
      graphs: (await backend.dashboards().findAllGraphs({ projectId: projectId() })).map(
        (row) => row.id,
      ),
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("deletes the board, its widgets, its stars and its stale srcdoc rows, and nothing of Reports", async () => {
      const boards = backend.boards();
      const mixed = await mixedBoard();
      const reports = await reportsBoard("Reports only");
      const other = await board("Other");
      const [onMixed, onOther, unplaced] = [
        await widget(mixed.board.id),
        await widget(other.id),
        await widget(),
      ];
      const staleOnMixed = await backend.findStaleCopyIds(projectId());
      await backend.seedStaleCopy({
        id: onOther.id,
        projectId: projectId(),
        dashboardId: other.id,
      });
      for (const userId of ["u", "v"]) {
        await boards.addStar({ projectId: projectId(), userId, star: boardStar(mixed.board.id) });
        await boards.addStar({ projectId: projectId(), userId, star: boardStar(other.id) });
      }
      const before = await reportsArea();

      await expect(
        boards.deleteBoard({ projectId: projectId(), dashboardId: mixed.board.id }),
      ).resolves.toMatchObject({ id: mixed.board.id });

      expect({
        boards: (await boards.findBoards({ projectId: projectId() })).map((row) => row.id),
        widgets: (await backend.widgets().findAll({ projectId: projectId() }))
          .map((row) => row.id)
          .toSorted(),
        stars: await boards.findStarredDashboardIds({ projectId: projectId(), userId: "v" }),
        stale: await backend.findStaleCopyIds(projectId()),
        reports: await reportsArea(),
      }).toEqual({
        boards: [other.id],
        widgets: [onOther.id, unplaced.id].toSorted(),
        stars: [other.id],
        stale: [onOther.id],
        reports: before,
      });
      expect({ staleOnMixed, onMixed: onMixed.dashboardId, before }).toEqual({
        staleOnMixed: [expect.any(String)],
        onMixed: mixed.board.id,
        before: {
          boards: expect.arrayContaining([
            [mixed.board.id, 1],
            [reports.board.id, 1],
          ]),
          graphs: expect.arrayContaining([mixed.graph.id, reports.graph.id]),
        },
      });
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("deletes the stale Dashboard row of a board holding no Reports chart, so Reports lists no copy", async () => {
      const created = await backend
        .dashboards()
        .createDashboard({ id: id("dash"), projectId: projectId(), name: "Widgets", order: 0 });
      await backend
        .boards()
        .createBoard({ id: created.id, projectId: projectId(), name: "Widgets" });
      await backend.seedStaleCopy({
        id: id("widget"),
        projectId: projectId(),
        dashboardId: created.id,
      });

      await backend.boards().deleteBoard({ projectId: projectId(), dashboardId: created.id });

      // Gone from DashboardsV2, the copy would show in Reports again had its row been kept.
      expect({
        reports: await backend
          .dashboards()
          .findDashboards({ projectId: projectId(), dashboardIds: [created.id] }),
        stale: await backend.findStaleCopyIds(projectId()),
      }).toEqual({ reports: [], stale: [] });
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("refuses the id of a board only Reports holds, and keeps that board and its charts", async () => {
      const reports = await reportsBoard("Reports only");
      const before = await reportsArea();

      await expect(
        backend.boards().deleteBoard({ projectId: projectId(), dashboardId: reports.board.id }),
      ).rejects.toThrow(Error);

      await expect(reportsArea()).resolves.toEqual(before);
    });

    /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
    it("deletes a widget with its stale srcdoc copy, and no other row", async () => {
      const created = await board();
      const [gone, kept] = [await widget(created.id), await widget(created.id)];
      for (const row of [gone, kept]) {
        await backend.seedStaleCopy({
          id: row.id,
          projectId: projectId(),
          dashboardId: created.id,
        });
      }

      await backend.widgets().deleteWidget({ id: gone.id, projectId: projectId() });

      expect({
        widgets: (await backend.widgets().findAll({ projectId: projectId() })).map((row) => row.id),
        stale: await backend.findStaleCopyIds(projectId()),
      }).toEqual({ widgets: [kept.id], stale: [kept.id] });
    });
  });
}

describe("given the memory board repository", () => {
  contractCases(memoryBackend());
});

describe.skipIf(!databaseUrl)("given the Postgres board repository", () => {
  const backend = postgresBackend(`board-contract-${randomUUID()}`);
  contractCases(backend);

  // Postgres only: the memory store holds parsed boards, so it cannot hold an unknown kind.
  /** @scenario "A board stored before Data from could be picked reads as before" */
  it("reads a Data from of a kind this release does not know as never picked", async () => {
    const projectId = backend.projectId();
    const boards = backend.boards();
    const made = await boards.createBoard({ id: id("dash"), projectId, name: "From later" });
    await database().dashboardsV2.updateMany({
      where: { id: made.id, projectId },
      data: { dataFrom: { kind: "warehouse", warehouseId: "wh-1" } },
    });
    // Throws on a missing row, so an absent board never passes for an unset Data from.
    const dataFromOf = (rows: readonly { id: string; dataFrom?: unknown }[]) => {
      const row = rows.find(({ id: rowId }) => rowId === made.id);
      if (!row) throw new Error(`board ${made.id} was not read`);
      return row.dataFrom;
    };

    expect({
      byIds: dataFromOf(await boards.findBoardsByIds({ projectId, dashboardIds: [made.id] })),
      listed: dataFromOf(await boards.findBoards({ projectId })),
      inProjects: dataFromOf(await boards.findBoardsInProjects({ projectIds: [projectId] })),
    }).toEqual({ byIds: undefined, listed: undefined, inProjects: undefined });
  });

  /** @scenario "AC199b Split: a Dashboards delete removes the board and its stale copy, and keeps every Reports chart" */
  it("leaves the Reports chart's Trigger and its sent alert untouched when a mixed board is deleted", async () => {
    const projectId = backend.projectId();
    const reports = await backend
      .dashboards()
      .createDashboard({ id: id("dash"), projectId, name: "Mixed", order: 0 });
    const chart = await backend.dashboards().createGraph({
      id: id("graph"),
      projectId,
      name: "Latency",
      graph: { type: "line" },
      filters: {},
      dashboardId: reports.id,
      layout: LAYOUT,
    });
    await backend.boards().createBoard({ id: reports.id, projectId, name: "Mixed" });
    await backend.seedStaleCopy({ id: id("widget"), projectId, dashboardId: reports.id });
    const trigger = await database().trigger.create({
      data: {
        name: "Latency alert",
        projectId,
        action: "SEND_EMAIL",
        actionParams: {},
        filters: {},
        customGraphId: chart.id,
      },
    });
    const sent = await database().triggerSent.create({
      data: { triggerId: trigger.id, customGraphId: chart.id, projectId },
    });
    const alerting = () =>
      Promise.all([
        database().dashboard.findMany({ where: { projectId, id: reports.id } }),
        database().customGraph.findMany({ where: { projectId, id: chart.id } }),
        database().trigger.findMany({ where: { projectId, id: trigger.id } }),
        database().triggerSent.findMany({ where: { projectId, id: sent.id } }),
      ]);
    const before = await alerting();

    await backend.boards().deleteBoard({ projectId, dashboardId: reports.id });

    expect(await alerting()).toEqual(before);
    expect(before.map((rows) => rows.length)).toEqual([1, 1, 1, 1]);
  });
});
