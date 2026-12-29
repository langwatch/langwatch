/**
 * @vitest-environment node
 * Whether a run's board reads the run's own project alone, by its Data from, its home or its
 * template.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import type { DashboardDataFrom, DashboardProduct } from "@langwatch/dashboard-contract";
import type { InsightRunBoard } from "@langwatch/insight-contract";
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  BOARD,
  MEMBER,
  project,
  runWorld,
  scriptedDashboard,
  scriptedPeers,
} from "../../app/__tests__/insight-daily-run.fixture.ts";
import { OTHER_PROJECT, PROJECT } from "../../app/__tests__/insight.fixture.ts";
import type { InsightRolloutService } from "../insight-rollout.service.ts";
import { InsightRunGateService } from "../insight-run-gate.service.ts";

const TEMPLATE: InsightRunBoard = { kind: "template", id: "data", name: "Data" };

/** What the gate answers for the board; `stored` is where the stored one is set to read. */
async function gateOf({
  board = BOARD,
  stored = {},
}: {
  board?: InsightRunBoard;
  stored?: { homeProduct?: DashboardProduct; dataFrom?: DashboardDataFrom };
}) {
  const world = runWorld();
  world.boards.set(BOARD.id, {
    name: BOARD.name,
    widgets: [{ id: "widget-only", name: "Total", queries: ["SELECT 1"] }],
    ...stored,
  });
  const { user, authz } = scriptedPeers(world);
  const { notifications } = await notificationsOverMemory({ sendsEmail: false });
  const gate = InsightRunGateService.create({
    rollout: createApiFixture<Pick<InsightRolloutService, "isEnabled">>({
      isEnabled: async () => true,
    }),
    projects: createApiFixture<ProjectApi>({
      findById: async () => project({ kind: "application", archived: false, firstMessage: true }),
    }),
    users: user,
    authz,
    dashboards: scriptedDashboard(world).dashboard,
    organizations: createApiFixture<OrganizationApi>({}),
    mail: notifications,
  });
  return gate.check({ projectId: PROJECT, userId: MEMBER, board });
}

describe("whether a run's board reads the run's own project alone", () => {
  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it.each<[boolean, string, DashboardDataFrom]>([
    [true, "the run's own project", { kind: "project", projectId: PROJECT }],
    [false, "another project", { kind: "project", projectId: OTHER_PROJECT }],
    [false, "all data", { kind: "all" }],
    [false, "coding agents", { kind: "coding-agents", userId: MEMBER }],
    [false, "Gateway", { kind: "gateway" }],
    [false, "Governance", { kind: "governance" }],
  ])("is %s when its Data from is %s", async (readsOwnProjectOnly, _source, dataFrom) => {
    expect(await gateOf({ stored: { dataFrom } })).toMatchObject({ ok: true, readsOwnProjectOnly });
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it.each<[boolean, DashboardProduct]>([
    [true, "llm-ops"],
    [true, "me"],
    [false, "gateway"],
    [false, "governance"],
    [false, null],
  ])("is %s with no Data from picked on a %s board", async (readsOwnProjectOnly, homeProduct) => {
    expect(await gateOf({ stored: { homeProduct } })).toMatchObject({
      ok: true,
      readsOwnProjectOnly,
    });
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("goes by the Data from picked over the board's home", async () => {
    const dataFrom = { kind: "project", projectId: PROJECT } as const;

    expect(await gateOf({ stored: { homeProduct: "gateway", dataFrom } })).toMatchObject({
      readsOwnProjectOnly: true,
    });
  });

  /** @scenario "A board that reads other data is not judged by the run's own project" */
  it("is true for a From LangWatch board, which reads the project it is open in", async () => {
    expect(await gateOf({ board: TEMPLATE })).toMatchObject({
      ok: true,
      readsOwnProjectOnly: true,
    });
  });
});
