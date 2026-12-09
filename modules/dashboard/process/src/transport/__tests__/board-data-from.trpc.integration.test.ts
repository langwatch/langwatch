/**
 * @vitest-environment node
 * A board's Data from on the real tRPC runtime, application and memory repositories: what a
 * member may pick, who may set it, and that a refused change leaves the board as it was.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import type { DashboardScope } from "@langwatch/dashboard-contract";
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
const OPS = "project-ops";
const SECRET = "project-secret";
const MINE = "project-personal-me";
const THEIRS = "project-personal-colleague";
const ME = "member-me";
const COLLEAGUE = "member-colleague";
const EDITOR = ["organization:view", "analytics:view", "analytics:create", "analytics:update"];
const VIEWER = ["organization:view", "analytics:view"];
const PRODUCTS = ["virtualKeys:view", "governance:view"];

/** Acme's projects; I read every one but Secret, and the personal projects are each member's. */
function world({ permissions = [...EDITOR, ...PRODUCTS] }: { permissions?: string[] } = {}) {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      projects: createDashboardTestProjects({
        organizations: { [SHOP]: ACME, [OPS]: ACME, [SECRET]: ACME, [MINE]: ACME, [THEIRS]: ACME },
        personalOwners: { [MINE]: ME, [THEIRS]: COLLEAGUE },
      }),
      authz: createDashboardTestAuthz({
        openProjectIds: [SHOP, OPS, MINE, THEIRS],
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
  return { as, board, stored };
}

async function codeOf(answer: Promise<unknown>): Promise<string | undefined> {
  const refused = await answer.then(
    () => expect.fail("the call was answered"),
    (error: { cause?: { code?: string } }) => error,
  );
  return refused.cause?.code;
}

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
