/**
 * @vitest-environment node
 * `boards.createAtScope` on the real tRPC runtime and memory repositories: one write, asking
 * `create` and `setScope`'s grants at the door, so a refused scope leaves no board behind.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestApp,
  createDashboardTestAuthz,
  TEST_ORGANIZATION_ID,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryDashboardRepositories } from "../../repositories/memory/memory.dashboard.repositories.ts";
import { boardTrpcTransport } from "../board.trpc.ts";

type TestContext = { actor: { id: string } };

const SHOP = "project-shop";
const ME = "member-me";
const CREATE_AND_UPDATE = ["analytics:view", "analytics:create", "analytics:update"];

/** A member whose grants in Shop are `permissions`, at the door and in the services alike. */
function seat({ permissions }: { permissions: readonly string[] }) {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: { authz: createDashboardTestAuthz({ permissions }) },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const caller = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => permissions.includes(permission),
    }),
  })
    .mount(boardTrpcTransport, () => app)
    .createCaller({ actor: { id: ME } });
  const stored = () => repositories.boards.findBoardsInProjects({ projectIds: [SHOP] });
  return { caller, stored };
}

describe("boards.createAtScope", () => {
  describe("given a member who may create and update dashboards in Shop", () => {
    /** @scenario "A board made in the library is made at its scope in one write" */
    it("makes an Only me board in one call, with no setScope after it", async () => {
      const { caller, stored } = seat({ permissions: CREATE_AND_UPDATE });

      const made = await caller.createAtScope({ projectId: SHOP, name: "Mine", scope: "PRIVATE" });

      expect(made.scope).toBe("PRIVATE");
      expect((await stored()).map(({ name, scope }) => [name, scope])).toEqual([
        ["Mine", "PRIVATE"],
      ]);
    });

    /** @scenario "A board made in the library is made at its scope in one write" */
    it("stamps an Organization board with its organization, as setScope does", async () => {
      const { caller, stored } = seat({ permissions: CREATE_AND_UPDATE });

      await caller.createAtScope({ projectId: SHOP, name: "Shared", scope: "ORGANIZATION" });

      expect((await stored()).map(({ scope, organizationId }) => [scope, organizationId])).toEqual([
        ["ORGANIZATION", TEST_ORGANIZATION_ID],
      ]);
    });
  });

  describe("given a member who may create but not update dashboards in Shop", () => {
    /** @scenario "A board made in the library is made at its scope in one write" */
    it("refuses an Organization board at the door, and writes nothing", async () => {
      const { caller, stored } = seat({ permissions: ["analytics:view", "analytics:create"] });

      await expect(
        caller.createAtScope({ projectId: SHOP, name: "Shared", scope: "ORGANIZATION" }),
      ).rejects.toMatchObject({ cause: { code: "permission_denied" } });
      expect(await stored()).toEqual([]);
    });

    /** @scenario "A board made in the library is made at its scope in one write" */
    it("still makes a Project board through boards.create", async () => {
      const { caller, stored } = seat({ permissions: ["analytics:view", "analytics:create"] });

      await caller.create({ projectId: SHOP, name: "Ours" });

      expect((await stored()).map(({ scope }) => scope)).toEqual(["PROJECT"]);
    });
  });

  describe("given a board made at the top of Dashboards, with no product", () => {
    /** @scenario "A dashboard is stored with no product and read back with none" */
    it("answers no product on the create and on every list, and LLM Ops where none is said", async () => {
      const { caller, stored } = seat({ permissions: CREATE_AND_UPDATE });

      const made = await caller.createAtScope({
        projectId: SHOP,
        name: "My week",
        scope: "PRIVATE",
        homeProduct: null,
      });
      await caller.createAtScope({ projectId: SHOP, name: "Ops", scope: "PRIVATE" });

      expect(made.homeProduct).toBeNull();
      expect((await stored()).map(({ name, homeProduct }) => [name, homeProduct])).toEqual(
        expect.arrayContaining([
          ["My week", null],
          ["Ops", "llm-ops"],
        ]),
      );
    });

    /** @scenario "A dashboard with no product cannot be shared with a project" */
    it("refuses it at Project, made so or set so, and writes nothing", async () => {
      const { caller, stored } = seat({ permissions: CREATE_AND_UPDATE });
      const refused = { cause: { code: "dashboard_home_needs_org_scope" } };

      await expect(
        caller.create({ projectId: SHOP, name: "Ours", homeProduct: null }),
      ).rejects.toMatchObject(refused);
      expect(await stored()).toEqual([]);

      const mine = await caller.createAtScope({
        projectId: SHOP,
        name: "My week",
        scope: "PRIVATE",
        homeProduct: null,
      });
      await expect(
        caller.setScope({ projectId: SHOP, dashboardId: mine.id, scope: "PROJECT" }),
      ).rejects.toMatchObject(refused);
      expect((await stored()).map(({ scope }) => scope)).toEqual(["PRIVATE"]);
    });

    /** @scenario "A dashboard made at the top of Dashboards belongs to no product" */
    it("still asks update at the door, as any Only me or Organization board does", async () => {
      const { caller, stored } = seat({ permissions: ["analytics:view", "analytics:create"] });

      await expect(
        caller.createAtScope({
          projectId: SHOP,
          name: "My week",
          scope: "PRIVATE",
          homeProduct: null,
        }),
      ).rejects.toMatchObject({ cause: { code: "permission_denied" } });
      expect(await stored()).toEqual([]);
    });
  });

  describe("given a caller asks for the board starred", () => {
    const starredIn = async (caller: ReturnType<typeof seat>["caller"]) =>
      (await caller.getAll({ projectId: SHOP })).map(({ name, isStarred }) => [name, isStarred]);

    /** @scenario "Create in the New dashboard dialog stores the board at once" */
    it("stores it at its scope and stars it for its maker, in the one call", async () => {
      const { caller, stored } = seat({ permissions: CREATE_AND_UPDATE });

      await caller.createAtScope({
        projectId: SHOP,
        name: "Weekly costs",
        scope: "ORGANIZATION",
        homeProduct: "gateway",
        starred: true,
      });

      expect((await stored()).map(({ scope, homeProduct }) => [scope, homeProduct])).toEqual([
        ["ORGANIZATION", "gateway"],
      ]);
      expect(await starredIn(caller)).toEqual([["Weekly costs", true]]);
    });

    it("stars a Project board made through boards.create too", async () => {
      const { caller } = seat({ permissions: CREATE_AND_UPDATE });

      await caller.create({ projectId: SHOP, name: "Ours", starred: true });

      expect(await starredIn(caller)).toEqual([["Ours", true]]);
    });

    /** @scenario "Create in the New dashboard dialog stores the board at once" */
    it("stars nothing when the caller does not ask, as no screen does", async () => {
      const { caller } = seat({ permissions: CREATE_AND_UPDATE });

      await caller.createAtScope({ projectId: SHOP, name: "Mine", scope: "PRIVATE" });

      expect(await starredIn(caller)).toEqual([["Mine", false]]);
    });

    /** @scenario "A refused Create keeps the dialog open and makes nothing" */
    it("stars nothing and stores nothing when the scope is refused", async () => {
      const { caller, stored } = seat({ permissions: ["analytics:view", "analytics:create"] });

      await expect(
        caller.createAtScope({
          projectId: SHOP,
          name: "Shared",
          scope: "ORGANIZATION",
          starred: true,
        }),
      ).rejects.toMatchObject({ cause: { code: "permission_denied" } });
      expect(await stored()).toEqual([]);
      expect(await starredIn(caller)).toEqual([]);
    });
  });
});
