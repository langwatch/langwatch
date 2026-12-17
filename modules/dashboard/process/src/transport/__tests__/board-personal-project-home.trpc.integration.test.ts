/**
 * @vitest-environment node
 * Boards stored in a personal project, on the real tRPC runtime, application and memory
 * repositories: always Coding agents boards, never Project, and never moved out.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v2.feature AC197, for the key in a team project
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import {
  MY_DASHBOARD_NAME,
  type DashboardHomeProduct,
  type DashboardScope,
} from "@langwatch/dashboard-contract";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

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
const PERSONAL = "project-personal";
const ME = "member-me";
const KEY = "key-nobody";
const WIDGET = {
  name: "Usage",
  code: "export default () => null;",
  queries: [{ name: "usage", sql: "SELECT 1" }],
};
const EDITOR = ["organization:view", "analytics:view", "analytics:create", "analytics:update"];

/** Shop and my personal project in Acme, where I may create and edit. */
function world() {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      projects: createDashboardTestProjects({
        organizations: { [SHOP]: ACME, [PERSONAL]: ACME },
        personalOwners: { [PERSONAL]: ME },
      }),
      authz: createDashboardTestAuthz({ permissions: EDITOR }),
    },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const me = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => EDITOR.includes(permission) }),
  })
    .mount(boardTrpcTransport, () => app)
    .createCaller({ actor: { id: ME } });

  /** A board of mine stored as it was before the rule: any home, or none named. */
  const storedBefore = ({
    projectId = PERSONAL,
    name,
    scope = "PROJECT",
    homeProduct,
  }: {
    projectId?: string;
    name: string;
    scope?: DashboardScope;
    homeProduct?: DashboardHomeProduct;
  }) =>
    repositories.boards.createBoard({
      id: `board-${name}`,
      projectId,
      name,
      createdById: ME,
      scope,
      ...(homeProduct === undefined ? {} : { homeProduct }),
    });
  const stored = async (dashboardId: string) => {
    const [row] = await repositories.boards.findBoardsByIds({
      projectId: PERSONAL,
      dashboardIds: [dashboardId],
    });
    return row;
  };
  /** The key a board is stored with, in any project; no answer carries it. */
  const storedKeyOf = async ({
    projectId,
    dashboardId,
  }: {
    projectId: string;
    dashboardId: string;
  }) => {
    const [row] = await repositories.boards.findBoardsByIds({
      projectId,
      dashboardIds: [dashboardId],
    });
    return row?.createdByApiKeyId;
  };
  const storedInPersonal = () =>
    repositories.boards.findBoardsInProjects({ projectIds: [PERSONAL] });
  const starredByMe = () =>
    repositories.boards.findStarredDashboardIds({ projectId: PERSONAL, userId: ME });
  return { app, me, storedBefore, stored, storedKeyOf, storedInPersonal, starredByMe };
}

async function codeOf(answer: Promise<unknown>): Promise<string | undefined> {
  const refused = await answer.then(
    () => expect.fail("the call was answered"),
    (error: { cause?: { code?: string } }) => error,
  );
  return refused.cause?.code;
}

const homes = (rows: readonly { name: string; homeProduct: DashboardHomeProduct }[]) =>
  rows.map(({ name, homeProduct }) => [name, homeProduct]);

describe("a board stored in my personal project", () => {
  describe("when it is made, whatever home is named", () => {
    /** @scenario "A board stored in my personal project is a Coding agents board" */
    it("stores it homed in Coding agents, and the library lists it there", async () => {
      const { me, storedInPersonal } = world();

      await me.create({ projectId: PERSONAL, name: "Ops view" });
      await me.create({ projectId: PERSONAL, name: "Spend", homeProduct: "gateway" });
      await me.create({ projectId: PERSONAL, name: "Agents", homeProduct: "me" });
      await me.create({ projectId: SHOP, name: "Shop board" });

      expect(homes(await storedInPersonal())).toEqual([
        ["Ops view", "me"],
        ["Spend", "me"],
        ["Agents", "me"],
      ]);
      expect(homes(await me.listInOrganization({ organizationId: ACME }))).toEqual(
        expect.arrayContaining([
          ["Ops view", "me"],
          ["Spend", "me"],
          ["Agents", "me"],
          ["Shop board", "llm-ops"],
        ]),
      );
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("starts at Only me with no scope named, by me or by a key that names nobody", async () => {
      const { app, me, stored } = world();

      const mine = await me.create({ projectId: PERSONAL, name: "Mine" });
      const byKey = await app.createBoard({
        projectId: PERSONAL,
        name: "By key",
        createdByApiKeyId: KEY,
      });
      const inShop = await me.create({ projectId: SHOP, name: "Shop board" });

      expect([mine.scope, mine.createdById]).toEqual(["PRIVATE", ME]);
      expect((await stored(mine.id))?.createdByApiKeyId).toBeNull();
      expect(byKey).toMatchObject({ scope: "PRIVATE", createdById: null, homeProduct: "me" });
      expect((await stored(byKey.id))?.createdByApiKeyId).toBe(KEY);
      expect(inShop.scope).toBe("PROJECT");
    });

    // A key's create reaches the application directly: the tRPC door always names a member.
    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("refuses a key that names nobody a wider scope, making nothing", async () => {
      const { app, storedInPersonal } = world();

      const refused = await app
        .createBoard({
          projectId: PERSONAL,
          name: "Shared",
          createdByApiKeyId: KEY,
          scope: "ORGANIZATION",
        })
        .then(
          () => expect.fail("the create was answered"),
          (error: { code?: string }) => error.code,
        );

      expect(refused).toBe("dashboard_scope_author_only");
      expect(await storedInPersonal()).toEqual([]);
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("lets a key that names nobody open the board it made and add a widget to it", async () => {
      const { app } = world();
      const byKey = await app.createBoard({
        projectId: PERSONAL,
        name: "By key",
        createdByApiKeyId: KEY,
      });
      const onBoard = { projectId: PERSONAL, dashboardId: byKey.id, apiKeyId: KEY };

      const opened = await app.getBoard(onBoard);
      const widget = await app.createDashboardWidget({ ...WIDGET, ...onBoard });

      expect([opened.id, opened.scope]).toEqual([byKey.id, "PRIVATE"]);
      expect(widget.dashboardId).toBe(byKey.id);
    });

    // One widget is checked with the board's own hidden test, the list with another: both agree.
    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("lets that key rename and remove the widget it added", async () => {
      const { app } = world();
      const byKey = await app.createBoard({
        projectId: PERSONAL,
        name: "By key",
        createdByApiKeyId: KEY,
      });
      const widget = await app.createDashboardWidget({
        ...WIDGET,
        projectId: PERSONAL,
        dashboardId: byKey.id,
        apiKeyId: KEY,
      });
      const onWidget = { projectId: PERSONAL, id: widget.id, apiKeyId: KEY };

      const renamed = await app.updateDashboardWidget({ ...onWidget, name: "Spend" });
      await app.deleteDashboardWidget(onWidget);

      expect(renamed.name).toBe("Spend");
      expect(await app.listDashboardWidgets({ projectId: PERSONAL, apiKeyId: KEY })).toEqual([]);
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("never makes a key's My dashboard the owner's My dashboard, nor stars it", async () => {
      const { app, starredByMe } = world();

      const byKey = await app.createBoard({
        projectId: PERSONAL,
        name: MY_DASHBOARD_NAME,
        createdByApiKeyId: KEY,
      });

      expect([byKey.createdById, byKey.myDashboardOfUserId ?? null]).toEqual([null, null]);
      expect(await starredByMe()).toEqual([]);
    });
  });

  describe("when it was stored before the rule, in LLM Ops, in Gateway or with no home", () => {
    /** @scenario "Boards already in my personal project read as Coding agents boards" */
    it("reads as a Coding agents board everywhere, keeping its scope, with no rewrite", async () => {
      const { me, storedBefore, stored } = world();
      const legacy = await storedBefore({ name: "Legacy" });
      await storedBefore({ name: "Gateway one", scope: "ORGANIZATION", homeProduct: "gateway" });
      await storedBefore({ projectId: SHOP, name: "Shop board", homeProduct: "llm-ops" });
      const ref = { projectId: PERSONAL, dashboardId: legacy.id };

      const library = await me.listInOrganization({ organizationId: ACME });
      const inProject = await me.getAll({ projectId: PERSONAL });
      const opened = await me.getById(ref);
      const renamed = await me.update({ ...ref, name: "Renamed" });

      expect(homes(library)).toEqual(
        expect.arrayContaining([
          ["Legacy", "me"],
          ["Gateway one", "me"],
          ["Shop board", "llm-ops"],
        ]),
      );
      expect(homes(inProject)).toEqual([
        ["Legacy", "me"],
        ["Gateway one", "me"],
      ]);
      expect([opened.homeProduct, opened.scope, renamed.homeProduct]).toEqual([
        "me",
        "PROJECT",
        "me",
      ]);
      expect((await stored(legacy.id))?.homeProduct).toBe("llm-ops");
    });

    /** @scenario "Boards already in my personal project read as Coding agents boards" */
    it("answers a scope change as a Coding agents board", async () => {
      const { me, storedBefore } = world();
      const legacy = await storedBefore({ name: "Legacy" });

      const shared = await me.setScope({
        projectId: PERSONAL,
        dashboardId: legacy.id,
        scope: "ORGANIZATION",
      });

      expect([shared.scope, shared.homeProduct]).toEqual(["ORGANIZATION", "me"]);
    });

    /** @scenario "Boards already in my personal project read as Coding agents boards" */
    it("answers a new Data from as a Coding agents board, with no rewrite", async () => {
      const { me, storedBefore, stored } = world();
      const legacy = await storedBefore({ name: "Legacy", homeProduct: "llm-ops" });
      const dataFrom = { kind: "coding-agents", userId: ME } as const;

      const picked = await me.setDataFrom({
        projectId: PERSONAL,
        dashboardId: legacy.id,
        dataFrom,
      });

      expect([picked.dataFrom, picked.homeProduct]).toEqual([dataFrom, "me"]);
      expect((await stored(legacy.id))?.homeProduct).toBe("llm-ops");
    });
  });

  describe("when Project scope is asked of it", () => {
    /** @scenario "The server refuses Project scope for a board in a personal project" */
    it("refuses a board made at Project, whatever home it names, and makes nothing", async () => {
      const { me, storedInPersonal } = world();

      const refused = await Promise.all(
        (["llm-ops", "me"] as const).map((homeProduct) =>
          codeOf(
            me.createAtScope({ projectId: PERSONAL, name: "Team", scope: "PROJECT", homeProduct }),
          ),
        ),
      );

      expect(refused).toEqual(["dashboard_home_needs_org_scope", "dashboard_home_needs_org_scope"]);
      expect(await storedInPersonal()).toEqual([]);
    });

    /** @scenario "The server refuses Project scope for a board in a personal project" */
    it("refuses a scope change to Project, and keeps the scope", async () => {
      const { me, storedBefore, stored } = world();
      const mine = await storedBefore({ name: "Mine", scope: "PRIVATE" });

      const refused = await codeOf(
        me.setScope({ projectId: PERSONAL, dashboardId: mine.id, scope: "PROJECT" }),
      );

      expect(refused).toBe("dashboard_home_needs_org_scope");
      expect((await stored(mine.id))?.scope).toBe("PRIVATE");
    });

    /** @scenario "The server refuses Project scope for a board in a personal project" */
    it("refuses Project even of a board stored at Project, yet keeps a scope it has", async () => {
      const { me, storedBefore, stored } = world();
      const legacy = await storedBefore({ name: "Legacy", scope: "PROJECT" });
      const mine = await storedBefore({ name: "Mine", scope: "PRIVATE" });

      const refused = await codeOf(
        me.setScope({ projectId: PERSONAL, dashboardId: legacy.id, scope: "PROJECT" }),
      );
      const kept = await me.setScope({
        projectId: PERSONAL,
        dashboardId: mine.id,
        scope: "PRIVATE",
      });

      expect(refused).toBe("dashboard_home_needs_org_scope");
      expect((await stored(legacy.id))?.scope).toBe("PROJECT");
      expect(kept.scope).toBe("PRIVATE");
    });
  });

  describe("when it is moved to another product", () => {
    /** @scenario "A board in my personal project cannot move out of Coding agents" */
    it("refuses every product but Coding agents, and it stays there", async () => {
      const { me, storedBefore, stored } = world();
      const mine = await storedBefore({ name: "Mine", scope: "PRIVATE", homeProduct: "me" });
      const ref = { projectId: PERSONAL, dashboardId: mine.id };

      const refused = await Promise.all(
        (["llm-ops", "gateway", "governance"] as const).map((homeProduct) =>
          codeOf(me.move({ ...ref, homeProduct })),
        ),
      );
      const kept = await me.move({ ...ref, homeProduct: "me" });

      expect(refused).toEqual([
        "dashboard_personal_project_home",
        "dashboard_personal_project_home",
        "dashboard_personal_project_home",
      ]);
      expect([kept.homeProduct, (await stored(mine.id))?.homeProduct]).toEqual(["me", "me"]);
    });
  });
});

describe("given a key that names nobody, in a team project", () => {
  // A Dashboards board, homed in LLM Ops. AC197's Reports clause (a board made through the
  // Analytics Reports route) is bound in dashboard-scope.wire.unit.test.ts.
  /** @scenario "AC197 Scope: a key that names no person stands where a project credential does" */
  it("starts it in LLM Ops at Project with no author, and records the key", async () => {
    const { app, storedKeyOf } = world();

    const byKey = await app.createBoard({
      projectId: SHOP,
      name: "By key",
      createdByApiKeyId: KEY,
    });

    expect(byKey).toMatchObject({ scope: "PROJECT", createdById: null, homeProduct: "llm-ops" });
    expect(await storedKeyOf({ projectId: SHOP, dashboardId: byKey.id })).toBe(KEY);
  });

  /** @scenario "AC197 Scope: a key that names no person stands where a project credential does" */
  it("does not find my Only me board for the key", async () => {
    const { app } = world();
    const mine = await app.createBoard({
      projectId: SHOP,
      name: "Mine",
      createdById: ME,
      scope: "PRIVATE",
    });

    const asKey = { projectId: SHOP, dashboardId: mine.id, apiKeyId: KEY };
    const refused = await app.getBoard(asKey).then(
      () => expect.fail("the board was answered"),
      (error: { code?: string }) => error.code,
    );

    expect(refused).toBe("dashboard_not_found");
  });
});
