/**
 * @vitest-environment node
 * A board's Data from on the real tRPC runtime, application and memory repositories: what a
 * member may pick, who may set it, and that a refused change leaves the board as it was.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import {
  createDashboardTestApp,
  createDashboardTestAuthz,
  createDashboardTestProjects,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryDashboardRepositories } from "../../repositories/memory/memory.dashboard.repositories.ts";
import { boardTrpcTransport } from "../board.trpc.ts";

type TestContext = { actor: { id: string } };

const ACME = "organization-acme";
const SHOP = "project-shop";
const OPS = "project-ops";
const SECRET = "project-secret";
const COMBINED = "project-combined";
const SECRET_COMBINED = "project-secret-combined";
const MINE = "project-personal-me";
const THEIRS = "project-personal-colleague";
const ME = "member-me";
const COLLEAGUE = "member-colleague";
const EDITOR = ["organization:view", "analytics:view", "analytics:create", "analytics:update"];
const VIEWER = ["organization:view", "analytics:view"];
const PRODUCTS = ["virtualKeys:view", "governance:view"];

/** Acme's projects; I read all but the two Secret ones, and each personal project is a member's. */
function world({ permissions = [...EDITOR, ...PRODUCTS] }: { permissions?: string[] } = {}) {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      projects: createDashboardTestProjects({
        organizations: Object.fromEntries(
          [SHOP, OPS, SECRET, COMBINED, SECRET_COMBINED, MINE, THEIRS].map((id) => [id, ACME]),
        ),
        personalOwners: { [MINE]: ME, [THEIRS]: COLLEAGUE },
        aggregateIds: [COMBINED, SECRET_COMBINED],
      }),
      authz: createDashboardTestAuthz({
        openProjectIds: [SHOP, OPS, COMBINED, MINE, THEIRS],
        permissions,
      }),
    },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const runtime = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => permissions.includes(permission),
    }),
  }).mount(boardTrpcTransport, () => app);
  const as = (userId: string) => runtime.createCaller({ actor: { id: userId } });

  /** My board in Shop, at the scope named. */
  const board = (scope: DashboardScope = "PRIVATE") =>
    repositories.boards.createBoard({
      id: `board-${scope}`,
      projectId: SHOP,
      name: "Agent health",
      createdById: ME,
      scope,
      homeProduct: "llm-ops",
      organizationId: scope === "ORGANIZATION" ? ACME : null,
    });
  const stored = async (dashboardId: string) => {
    const [row] = await repositories.boards.findBoardsByIds({
      projectId: SHOP,
      dashboardIds: [dashboardId],
    });
    return row;
  };
  /** A source stored before the server refused it. */
  const storeDataFrom = (dashboardId: string, projectId: string) =>
    repositories.boards.updateBoard({
      projectId: SHOP,
      dashboardId,
      data: { dataFrom: { kind: "project", projectId } },
    });
  /** Every board stored in Shop. */
  const boards = () => repositories.boards.findBoardsInProjects({ projectIds: [SHOP] });
  const updates = vi.spyOn(repositories.boards, "updateBoard");
  return { app, as, board, boards, stored, storeDataFrom, updates };
}

type Refusal = { code?: string; meta?: Record<string, unknown> };

async function refusalOf(answer: Promise<unknown>): Promise<Refusal | undefined> {
  const refused = await answer.then(
    () => expect.fail("the call was answered"),
    (error: { cause?: Refusal }) => error,
  );
  return refused.cause;
}

/** Sources I may not pick, each with the kind its refusal names. */
const REFUSED_SOURCES = [
  ["a project I cannot read", { kind: "project", projectId: SECRET }, "project"],
  ["a combined project I read", { kind: "project", projectId: COMBINED }, "aggregate"],
  ["a combined project I cannot read", { kind: "project", projectId: SECRET_COMBINED }, "project"],
  ["another's personal project", { kind: "project", projectId: THEIRS }, "project"],
  ["another's coding agents", { kind: "coding-agents", userId: COLLEAGUE }, "coding-agents"],
] as const;

const codeOf = async (answer: Promise<unknown>) => (await refusalOf(answer))?.code;

const ref = (dashboardId: string) => ({ projectId: SHOP, dashboardId });

describe("a board's Data from", () => {
  describe("given a member who reads Shop and Ops and may open Gateway and Governance", () => {
    /** @scenario "Data from is a picker grouped by product" */
    /** @scenario "Typing in Data from finds any project I read" */
    it("offers the projects I read by name, and Gateway and Governance", async () => {
      const { as } = world();

      const sources = await as(ME).dataFromSources({ organizationId: ACME });

      expect(sources.projects.map(({ id }) => id)).toEqual([OPS, SHOP]);
      expect([sources.gateway, sources.governance]).toEqual([true, true]);
    });

    /** @scenario "Typing in Data from finds any project I read" */
    it("never offers a project I cannot read, or anyone's personal project", async () => {
      const { as } = world();

      const sources = await as(ME).dataFromSources({ organizationId: ACME });

      const offered = sources.projects.map(({ id }) => id);
      expect(offered).not.toContain(SECRET);
      expect(offered).not.toContain(THEIRS);
      expect(offered).not.toContain(MINE);
    });

    /** @scenario "Picking a source makes the board read it" */
    it("stores the picked project, and every reader's list carries it", async () => {
      const { as, board } = world();
      const shared = await board("ORGANIZATION");

      const saved = await as(ME).setDataFrom({
        ...ref(shared.id),
        dataFrom: { kind: "project", projectId: OPS },
      });
      const [listed] = await as(COLLEAGUE).getAll({ projectId: SHOP });

      expect(saved.dataFrom).toEqual({ kind: "project", projectId: OPS });
      expect(listed?.dataFrom).toEqual({ kind: "project", projectId: OPS });
    });

    /** @scenario "Picking a source never changes who can see the board" */
    it("keeps an Only me board Only me, whatever source is picked", async () => {
      const { as, board, stored } = world();
      const mine = await board("PRIVATE");
      const sources = [
        { kind: "all" },
        { kind: "project", projectId: OPS },
        { kind: "coding-agents", userId: ME },
        { kind: "gateway" },
        { kind: "governance" },
      ] as const;

      for (const dataFrom of sources) {
        await as(ME).setDataFrom({ ...ref(mine.id), dataFrom });
        expect(await stored(mine.id)).toMatchObject({
          scope: "PRIVATE",
          homeProduct: "llm-ops",
          organizationId: null,
          dataFrom,
        });
      }
    });

    /** @scenario "Coding agents offers only my own, to every member" */
    it("refuses another member's coding agents, and the board is unchanged", async () => {
      const { as, board, stored } = world();
      const mine = await board();
      await as(ME).setDataFrom({ ...ref(mine.id), dataFrom: { kind: "project", projectId: OPS } });

      const refused = await codeOf(
        as(ME).setDataFrom({
          ...ref(mine.id),
          dataFrom: { kind: "coding-agents", userId: COLLEAGUE },
        }),
      );

      expect(refused).toBe("dashboard_data_from_refused");
      expect((await stored(mine.id))?.dataFrom).toEqual({ kind: "project", projectId: OPS });
    });

    /** @scenario "Typing in Data from finds any project I read" */
    it("refuses a project I cannot read, and the board is unchanged", async () => {
      const { as, board, stored } = world();
      const mine = await board();

      const refused = await Promise.all([
        codeOf(
          as(ME).setDataFrom({
            ...ref(mine.id),
            dataFrom: { kind: "project", projectId: SECRET },
          }),
        ),
        codeOf(
          as(ME).setDataFrom({
            ...ref(mine.id),
            dataFrom: { kind: "project", projectId: THEIRS },
          }),
        ),
      ]);

      expect(refused).toEqual(["dashboard_data_from_refused", "dashboard_data_from_refused"]);
      expect((await stored(mine.id))?.dataFrom ?? null).toBeNull();
    });

    /** @scenario "Data from never offers a combined project" */
    it("never offers a combined project, though I read it", async () => {
      const { as } = world();

      const sources = await as(ME).dataFromSources({ organizationId: ACME });

      expect(sources.projects.map(({ id }) => id)).not.toContain(COMBINED);
    });

    /** @scenario "Data from never offers a combined project" */
    it("refuses a combined project by name, and the board is unchanged", async () => {
      const { as, board, stored } = world();
      const mine = await board();
      const pick = (projectId: string) =>
        refusalOf(
          as(ME).setDataFrom({ ...ref(mine.id), dataFrom: { kind: "project", projectId } }),
        );

      expect(await pick(COMBINED)).toMatchObject({
        code: "dashboard_data_from_refused",
        meta: { kind: "aggregate" },
      });
      // One I cannot read is refused as any project I cannot read: nothing says what it is.
      expect(await pick(SECRET_COMBINED)).toMatchObject({
        code: "dashboard_data_from_refused",
        meta: { kind: "project" },
      });
      expect((await stored(mine.id))?.dataFrom ?? null).toBeNull();
    });

    /** @scenario "A board already on a combined project says so in place of its charts" */
    it.each([
      ["names a combined project I read", COMBINED, `Project ${COMBINED}`],
      ["names no combined project I cannot read", SECRET_COMBINED, undefined],
      ["names no ordinary project", OPS, undefined],
    ])("%s on the board already reading it", async (_says, projectId, name) => {
      const { as, board, storeDataFrom } = world();
      const mine = await board();
      await storeDataFrom(mine.id, projectId);

      const [listed] = await as(ME).getAll({ projectId: SHOP });

      expect(listed?.dataFrom).toEqual({ kind: "project", projectId });
      expect(listed?.dataFromAggregateName).toBe(name);
    });
  });

  describe("given a new board made with a Data from", () => {
    const OPS_DATA = { kind: "project", projectId: OPS } as const;

    /** @scenario "A new board's Data from is checked before the board is made" */
    it.each(["PRIVATE", "PROJECT", "ORGANIZATION"] as const)(
      "stores one I may pick in the write that makes the %s board",
      async (scope) => {
        const { as, boards, updates } = world();

        const made = await as(ME).createAtScope({
          projectId: SHOP,
          name: "Copy",
          scope,
          dataFrom: OPS_DATA,
        });

        expect(made).toMatchObject({ scope, dataFrom: OPS_DATA });
        expect(await boards()).toEqual([
          expect.objectContaining({ id: made.id, scope, dataFrom: OPS_DATA }),
        ]);
        expect(updates).not.toHaveBeenCalled();
      },
    );

    /** @scenario "A new board's Data from is checked before the board is made" */
    it.each(REFUSED_SOURCES)("refuses %s, and makes no board", async (_source, dataFrom, kind) => {
      const { as, boards } = world();

      const refused = await refusalOf(
        as(ME).createAtScope({ projectId: SHOP, name: "Copy", scope: "PRIVATE", dataFrom }),
      );

      expect(refused).toMatchObject({ code: "dashboard_data_from_refused", meta: { kind } });
      expect(await boards()).toEqual([]);
    });

    /** @scenario "A new board's Data from is checked before the board is made" */
    it.each(REFUSED_SOURCES)("refuses %s with no scope named", async (_source, dataFrom, kind) => {
      const { app, boards } = world();

      await expect(
        app.createBoard({ projectId: SHOP, name: "Copy", createdById: ME, dataFrom }),
      ).rejects.toMatchObject({ code: "dashboard_data_from_refused", meta: { kind } });
      expect(await boards()).toEqual([]);
    });

    /** @scenario "A new board's Data from is checked before the board is made" */
    it("stores one I may pick with no scope named, and none when none is given", async () => {
      const { app, boards } = world();

      const mine = { projectId: SHOP, createdById: ME };
      await app.createBoard({ ...mine, name: "Reads Ops", dataFrom: OPS_DATA });
      await app.createBoard({ ...mine, name: "Never picked" });

      const read = (await boards()).map(({ name, scope, dataFrom }) => [name, scope, dataFrom]);
      expect(read).toEqual([
        ["Reads Ops", "PROJECT", OPS_DATA],
        ["Never picked", "PROJECT", undefined],
      ]);
    });

    /** @scenario "A new board's Data from is checked before the board is made" */
    it("refuses any source to a caller who is no member, and makes no board", async () => {
      const { app, boards } = world();

      await expect(
        app.createBoard({ projectId: SHOP, name: "Copy", dataFrom: { kind: "all" } }),
      ).rejects.toMatchObject({ code: "dashboard_data_from_refused" });
      expect(await boards()).toEqual([]);
    });

    /** @scenario "A new board's Data from is checked before the board is made" */
    it("refuses a member who may create but not edit, as a Data from change does", async () => {
      const { as, boards } = world({
        permissions: ["organization:view", "analytics:view", "analytics:create"],
      });

      const refused = await codeOf(
        as(ME).createAtScope({
          projectId: SHOP,
          name: "Copy",
          scope: "PROJECT",
          dataFrom: OPS_DATA,
        }),
      );

      expect(refused).toBe("permission_denied");
      expect(await boards()).toEqual([]);
    });
  });

  describe("given a member who may open neither Gateway nor Governance", () => {
    /** @scenario "Gateway and Governance are offered only to a member who may open them" */
    it("offers neither, and refuses a change to either", async () => {
      const { as, board, stored } = world({ permissions: EDITOR });
      const mine = await board();

      const sources = await as(ME).dataFromSources({ organizationId: ACME });
      const refused = await Promise.all([
        codeOf(as(ME).setDataFrom({ ...ref(mine.id), dataFrom: { kind: "gateway" } })),
        codeOf(as(ME).setDataFrom({ ...ref(mine.id), dataFrom: { kind: "governance" } })),
      ]);

      expect([sources.gateway, sources.governance]).toEqual([false, false]);
      expect(refused).toEqual(["dashboard_data_from_refused", "dashboard_data_from_refused"]);
      expect((await stored(mine.id))?.dataFrom ?? null).toBeNull();
    });
  });

  describe('given my Organization board whose Data from is "All your data"', () => {
    /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
    it("stores no member's identity in it, so each reader reads their own", async () => {
      const { as, board } = world({ permissions: EDITOR });
      const shared = await board("ORGANIZATION");

      const saved = await as(ME).setDataFrom({ ...ref(shared.id), dataFrom: { kind: "all" } });
      const [listed] = await as(COLLEAGUE).getAll({ projectId: SHOP });

      expect(saved).toMatchObject({ scope: "ORGANIZATION", dataFrom: { kind: "all" } });
      expect(listed?.dataFrom).toEqual({ kind: "all" });
    });
  });

  describe("given a member who may only view the board", () => {
    /** @scenario "Only a member who may edit the board can change Data from" */
    it("refuses the change with permission_denied, and the board is unchanged", async () => {
      const { as, board, stored } = world({ permissions: [...VIEWER, ...PRODUCTS] });
      const shared = await board("ORGANIZATION");

      const refused = await codeOf(
        as(COLLEAGUE).setDataFrom({ ...ref(shared.id), dataFrom: { kind: "governance" } }),
      );

      expect(refused).toBe("permission_denied");
      expect((await stored(shared.id))?.dataFrom ?? null).toBeNull();
    });
  });

  describe("given a board stored before Data from could be picked", () => {
    /** @scenario "A board stored before Data from could be picked reads as before" */
    it("lists it with no Data from, so it reads what it read before", async () => {
      const { as, board } = world();
      await board("PROJECT");

      const [listed] = await as(ME).getAll({ projectId: SHOP });

      expect(listed?.dataFrom ?? null).toBeNull();
    });
  });
});
