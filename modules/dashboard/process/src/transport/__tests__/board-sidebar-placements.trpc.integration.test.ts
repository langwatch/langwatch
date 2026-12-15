/**
 * @vitest-environment node
 * A member's own placements, on the real tRPC runtime, application and memory repositories: the
 * organization floor every seat holds is enough, and every area takes one, Gateway included.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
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
const MEMBER = "member-one";
/** The door asks only what every seat holds; the board is read under the member's grants. */
const DOOR_PERMITS = ["organization:view"];

async function world() {
  const repositories = MemoryDashboardRepositories.create();
  const made = await repositories.boards.createBoard({
    id: "board-agent-health",
    projectId: SHOP,
    name: "Agent health",
    createdById: "someone",
    scope: "ORGANIZATION",
    organizationId: ACME,
  });
  const app = createDashboardTestApp({
    repositories,
    dependencies: {
      projects: createDashboardTestProjects({ organizations: { [SHOP]: ACME } }),
      authz: createDashboardTestAuthz(),
    },
  });
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  const runtime = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({
      permits: (permission) => DOOR_PERMITS.includes(permission),
    }),
  }).mount(boardTrpcTransport, () => app);
  return { member: runtime.createCaller({ actor: { id: MEMBER } }), boardId: made.id };
}

/** The tRPC code a refused call answers with; a malformed input is BAD_REQUEST. */
async function codeOf(answer: Promise<unknown>): Promise<string | undefined> {
  const refused = await answer.then(
    () => expect.fail("the call was answered"),
    (error: { code?: string }) => error,
  );
  return refused.code;
}

describe("a member's sidebar placements over tRPC", () => {
  const acme = { organizationId: ACME } as const;
  const codingAgents = { ...acme, sidebar: { area: "me" } } as const;

  /** @scenario "My additions and removals are stored per member, organization and area" */
  it("adds, removes and reads back the member's placements", async () => {
    const { member, boardId } = await world();

    expect(await member.addToSidebar({ ...codingAgents, dashboardIds: [boardId] })).toEqual({
      success: true,
    });
    expect(await member.sidebarPlacements(acme)).toEqual({
      sidebars: [{ sidebar: { area: "me" }, addedIds: [boardId], removedIds: [] }],
    });
    expect(await member.removeFromSidebar({ ...codingAgents, dashboardId: boardId })).toEqual({
      success: true,
    });
    expect(await member.sidebarPlacements(acme)).toEqual({
      sidebars: [{ sidebar: { area: "me" }, addedIds: [], removedIds: [boardId] }],
    });
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("places a board on every area, Gateway with no extra gate", async () => {
    const { member, boardId } = await world();
    const sidebars = [
      { area: "gateway" },
      { area: "governance" },
      { area: "llm-ops", projectId: SHOP },
      { area: "dashboards" },
    ] as const;

    for (const sidebar of sidebars) {
      await member.addToSidebar({ ...acme, sidebar, dashboardIds: [boardId] });
    }

    const { sidebars: placed } = await member.sidebarPlacements(acme);
    expect(placed).toEqual(
      expect.arrayContaining(
        sidebars.map((sidebar) => ({ sidebar, addedIds: [boardId], removedIds: [] })),
      ),
    );
    expect(placed).toHaveLength(sidebars.length);
  });

  it("refuses a bad sidebar, an empty add and an unseen board", async () => {
    const { member, boardId } = await world();

    const refused = await Promise.all([
      codeOf(
        member.addToSidebar({
          ...acme,
          sidebar: { area: "settings" },
          dashboardIds: [boardId],
        } as never),
      ),
      codeOf(
        member.addToSidebar({
          ...acme,
          sidebar: { area: "llm-ops" },
          dashboardIds: [boardId],
        } as never),
      ),
      codeOf(member.addToSidebar({ ...codingAgents, dashboardIds: [] })),
      codeOf(member.removeFromSidebar({ ...codingAgents, dashboardId: "board-unseen" })),
    ]);

    expect(refused).toEqual(["BAD_REQUEST", "BAD_REQUEST", "BAD_REQUEST", "NOT_FOUND"]);
    expect(await member.sidebarPlacements(acme)).toEqual({ sidebars: [] });
  });
});
