/**
 * @vitest-environment node
 * `boards.resolve`, a board of the organization by id for the org-level board pages, on the real
 * tRPC runtime over the real dashboard application and memory repositories.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDashboardTestAnalytics,
  createDashboardTestApp,
  createDashboardTestAuthz,
  createDashboardTestProjects,
} from "../../app/__tests__/dashboard.fixture.ts";
import { MemoryDashboardRepositories } from "../../repositories/memory/memory.dashboard.repositories.ts";
import { boardTrpcTransport } from "../board.trpc.ts";

type TestContext = { actor: { id: string } };

const ACME = "organization-acme";
const BETA = "organization-beta";
const SHOP = "project-shop";
const OPS = "project-ops";
const BETA_PROJECT = "project-beta";
const PERSONAL = "project-personal";
const ME = "member-me";
const COLLEAGUE = "member-colleague";

/**
 * Acme's two projects and another organization's, the seat's readable ones and those off. A
 * non-member holds no `organization:view` on the organization asked, nor `analytics:view`.
 */
async function organization({
  readable,
  dashboardsOffIn = [],
  member = true,
  personalOwner,
}: {
  readable: readonly string[];
  dashboardsOffIn?: readonly string[];
  member?: boolean;
  /** Whose personal project `PERSONAL` is; unset, there is none. */
  personalOwner?: string;
}) {
  const repositories = MemoryDashboardRepositories.create();
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      analytics: createDashboardTestAnalytics({
        isDashboardsEnabled: async ({ projectId }) => !dashboardsOffIn.includes(projectId),
      }),
      projects: createDashboardTestProjects({
        organizations: {
          [SHOP]: ACME,
          [OPS]: ACME,
          [BETA_PROJECT]: BETA,
          ...(personalOwner ? { [PERSONAL]: ACME } : {}),
        },
        ...(personalOwner ? { personalOwners: { [PERSONAL]: personalOwner } } : {}),
      }),
      authz: createDashboardTestAuthz({ openProjectIds: readable }),
    },
  });
  const board = async ({
    projectId,
    name,
    scope = "PROJECT",
  }: {
    projectId: string;
    name: string;
    scope?: DashboardScope;
  }) => {
    const id = `board-${name}`;
    await repositories.boards.createBoard({ id, projectId, name, createdById: ME, scope });
    if (scope !== "ORGANIZATION") return id;
    const organizationId = projectId === BETA_PROJECT ? BETA : ACME;
    await repositories.boards.updateBoard({ projectId, dashboardId: id, data: { organizationId } });
    return id;
  };
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const caller = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) =>
        member && ["organization:view", "analytics:view"].includes(permission),
    }),
  })
    .mount(boardTrpcTransport, () => app)
    .createCaller({ actor: { id: ME } });
  const resolve = (dashboardId: string) => caller.resolve({ organizationId: ACME, dashboardId });

  return { board, resolve, caller };
}

/** The refusal as the wire carries it, for comparing two answers and searching its text. */
async function refusalOf(answer: Promise<unknown>) {
  const error = await answer.then(
    () => expect.fail("resolve answered a board"),
    (refused: { message: string; cause?: { code?: string; meta?: unknown } }) => refused,
  );
  const { code, meta } = error.cause ?? {};
  return { code, meta, text: JSON.stringify({ message: error.message, meta }) };
}

describe("resolving a board of the organization by id", () => {
  describe("given a Project board of a project the member reads", () => {
    /** @scenario "A Project board opens at its org-level address" */
    it("answers its scope and names its project, opening it in place", async () => {
      const { board, resolve } = await organization({ readable: [SHOP, OPS] });
      const id = await board({ projectId: SHOP, name: "Shop board" });

      const resolved = await resolve(id);

      expect(resolved).toMatchObject({ id, scope: "PROJECT", project: { id: SHOP } });
    });
  });

  describe("given a Project board of a project the member cannot read", () => {
    /** @scenario "A Project board of a project I cannot read is not available at org level" */
    it("answers not found, naming no project", async () => {
      const { board, resolve } = await organization({ readable: [SHOP] });
      const id = await board({ projectId: OPS, name: "Ops board" });

      const refusal = await refusalOf(resolve(id));

      expect(refusal.code).toBe("dashboard_not_found");
      expect(refusal.text).not.toContain(OPS);
    });
  });

  describe("given an Organization board whose project the member cannot read", () => {
    it("answers it with no project named, opening in a project the member reads", async () => {
      const { board, resolve } = await organization({ readable: [SHOP] });
      const id = await board({ projectId: OPS, name: "For everyone", scope: "ORGANIZATION" });

      const resolved = await resolve(id);

      expect(resolved).toMatchObject({ project: null, openProject: { id: SHOP } });
    });
  });

  describe("given a shared board stored in a personal project", () => {
    const shared = { projectId: PERSONAL, name: "Ada's board", scope: "ORGANIZATION" } as const;

    /** @scenario "A shared board stored in my personal project keeps reading it" */
    it("marks the project as the reader's own, by id and in another project's list", async () => {
      const { board, resolve, caller } = await organization({
        readable: [SHOP, PERSONAL],
        personalOwner: ME,
      });
      const id = await board(shared);

      const resolved = await resolve(id);
      const inShop = await caller.getAll({ projectId: SHOP, includeOrganization: true });

      expect(resolved.project).toMatchObject({ id: PERSONAL, isOwnPersonal: true });
      expect(inShop.find((row) => row.id === id)?.ownerProject).toMatchObject({
        id: PERSONAL,
        isOwnPersonal: true,
      });
    });

    /** @scenario "A shared board stored in a colleague's personal project reads the project in view" */
    it("names nothing of the project to a reader who may not read it", async () => {
      const { board, resolve, caller } = await organization({
        readable: [SHOP],
        personalOwner: COLLEAGUE,
      });
      const id = await board(shared);

      const resolved = await resolve(id);
      const inShop = await caller.getAll({ projectId: SHOP, includeOrganization: true });

      expect(resolved).toMatchObject({ project: null, openProject: { id: SHOP } });
      expect(JSON.stringify(resolved)).not.toContain(PERSONAL);
      expect(JSON.stringify(resolved)).not.toContain("isOthersPersonal");
      expect(inShop.find((row) => row.id === id)?.ownerProject).toBeNull();
    });

    /** @scenario "A shared board stored in a colleague's personal project reads the project in view" */
    /** @scenario "A shared Coding agents board stored in a colleague's personal project reads the project in view" */
    it("never marks a colleague's project as the reader's own, even one they may read", async () => {
      const { board, resolve } = await organization({
        readable: [SHOP, PERSONAL],
        personalOwner: COLLEAGUE,
      });
      const id = await board(shared);

      const { project } = await resolve(id);

      expect(project?.id).toBe(PERSONAL);
      expect(project).not.toHaveProperty("isOwnPersonal");
      expect(project).toHaveProperty("isOthersPersonal", true);
    });

    /** @scenario "A shared Coding agents board stored in a shared project keeps reading it" */
    it("marks a project the organization shares as nobody's personal project", async () => {
      const { board, resolve } = await organization({ readable: [SHOP] });
      const id = await board({ projectId: SHOP, name: "Shop agents", scope: "ORGANIZATION" });

      const { project } = await resolve(id);

      expect(project?.id).toBe(SHOP);
      expect(project).not.toHaveProperty("isOwnPersonal");
      expect(project).not.toHaveProperty("isOthersPersonal");
    });
  });

  describe("given a board of another organization", () => {
    /** @scenario "A board of another organization is not found by id" */
    it("answers exactly as for a board that does not exist", async () => {
      const { board, resolve } = await organization({ readable: [SHOP, OPS, BETA_PROJECT] });
      const id = await board({ projectId: BETA_PROJECT, name: "Beta", scope: "ORGANIZATION" });

      const elsewhere = await refusalOf(resolve(id));
      const missing = await refusalOf(resolve("board-never-made"));

      expect(elsewhere.code).toBe("dashboard_not_found");
      expect({ code: elsewhere.code, meta: elsewhere.meta }).toEqual({
        code: missing.code,
        meta: missing.meta,
      });
    });
  });

  describe("given a board of an organization the member is not in", () => {
    /** @scenario "A board of an organization I am not a member of reads as not available" */
    it("refuses at the door exactly as for a board that does not exist there", async () => {
      const { board, caller } = await organization({ readable: [SHOP, OPS], member: false });
      const id = await board({
        projectId: BETA_PROJECT,
        name: "Beta launch",
        scope: "ORGANIZATION",
      });

      const there = await refusalOf(caller.resolve({ organizationId: BETA, dashboardId: id }));
      const missing = await refusalOf(
        caller.resolve({ organizationId: BETA, dashboardId: "board-never-made" }),
      );

      expect(there.code).toBe("permission_denied");
      expect(there.text).not.toContain("Beta launch");
      expect({ code: there.code, meta: there.meta }).toEqual({
        code: missing.code,
        meta: missing.meta,
      });
    });
  });

  describe("given a project of the organization with Dashboards off", () => {
    /** @scenario "Boards of a project with Dashboards off are not in the organization's area" */
    it("resolves no board that project owns, its Organization boards included", async () => {
      const { board, resolve } = await organization({
        readable: [SHOP, OPS],
        dashboardsOffIn: [OPS],
      });
      const projectBoard = await board({ projectId: OPS, name: "Ops board" });
      const forEveryone = await board({ projectId: OPS, name: "Ops all", scope: "ORGANIZATION" });

      expect((await refusalOf(resolve(projectBoard))).code).toBe("dashboard_not_found");
      expect((await refusalOf(resolve(forEveryone))).code).toBe("dashboard_not_found");
    });
  });
});
