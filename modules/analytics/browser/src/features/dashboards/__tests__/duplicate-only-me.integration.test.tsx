/**
 * @vitest-environment jsdom
 * Who sees a copy made from the rows a project's sidebars list a board in: as the server holds the
 * board now, whatever the list says.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardHomeProduct, DashboardScope } from "@langwatch/dashboard-contract";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { SavedDashboardsSection } from "../ui/sections/saved-dashboards-section.tsx";
import { StarredDashboardsSection } from "../ui/sections/starred-dashboards-section.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const NOTES = {
  ...HOME_BOARD,
  scope: "PRIVATE",
  id: "board-notes",
  name: "My notes",
  order: 0,
  description: null,
  createdById: "user-1",
  myDashboardOfUserId: null,
  isStarred: false,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  _count: { graphs: 0 },
};

function renderRow({
  element,
  isPinned = false,
  listed = "PRIVATE",
  stored = "PRIVATE",
  homeProduct = HOME_BOARD.homeProduct,
  permissions,
}: {
  element: ReactElement;
  isPinned?: boolean;
  /** The board's scope as the sidebar last read it. */
  listed?: DashboardScope;
  /** Its scope as the server holds it now. */
  stored?: DashboardScope;
  homeProduct?: DashboardHomeProduct;
  /** The member's grants; without analytics:update the server refuses `createAtScope`. */
  permissions?: readonly string[];
}) {
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    ...(permissions ? { permissions } : {}),
  });
  const row = { ...NOTES, scope: listed, homeProduct };
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall) => {
    calls.push(call);
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([row]);
      case "boards.listStarred":
        return Promise.resolve(isPinned ? [{ kind: "board", dashboard: row }] : []);
      case "boards.getById":
        return Promise.resolve({ ...row, scope: stored, dataFrom: null });
      case "dashboardWidgets.list":
        return Promise.resolve([]);
      case "boards.createAtScope":
        if (permissions && !permissions.includes("analytics:update")) {
          const meta = { permission: "analytics:update" };
          return Promise.reject(new UiProcedureRefusal("permission_denied", 403, meta));
        }
        return Promise.resolve({ ...NOTES, id: "board-new" });
      case "boards.create":
        return Promise.resolve({ ...NOTES, id: "board-new", scope: "PROJECT" });
      case "boards.update":
      case "dashboardWidgets.batchUpdateLayouts":
        return Promise.resolve({ success: true });
      default:
        return NO_PROCEDURES(call);
    }
  };
  renderDashboards({ element, host, answer });
  return { host, calls, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

const inputsTo = (calls: UiProcedureCall[], path: string) =>
  calls.filter((call) => call.path === path).map(({ input }) => input);

/** Every write a copy sent, by path. */
const writes = (calls: UiProcedureCall[]) =>
  calls
    .map(({ path }) => path)
    .filter((path) => /^(boards|dashboardWidgets)\.(batch|create|delete|set|up)/.test(path));

const SIDEBAR = <SavedDashboardsSection openPath="" />;
const ROWS = [
  { row: "sidebar row", element: SIDEBAR, isPinned: false },
  { row: "pinned row", element: <StarredDashboardsSection />, isPinned: true },
];

describe("duplicating a board from a project's sidebars", () => {
  describe("given a member who may create and edit dashboards", () => {
    /** @scenario "A copy of an Only me board is Only me" */
    it.each(ROWS)("makes an Only me copy from its $row, still listed as Project", async (shown) => {
      const { element, isPinned } = shown;
      const { host, calls, user } = renderRow({ element, isPinned, listed: "PROJECT" });

      await user.click(await screen.findByRole("button", { name: "Actions for My notes" }));
      await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

      await waitFor(() => expect(host.navigations).toHaveLength(1));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { projectId: "proj-1", name: "My notes copy", scope: "PRIVATE" },
      ]);
      expect(inputsTo(calls, "boards.create")).toEqual([]);
    });

    /** @scenario "A copy of an Only me board is Only me" */
    it.each(["PROJECT", "ORGANIZATION"] as const)(
      "makes a Project copy of a board now at %s",
      async (stored) => {
        const { host, calls, user } = renderRow({ element: SIDEBAR, stored });

        await user.click(await screen.findByRole("button", { name: "Actions for My notes" }));
        await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

        await waitFor(() => expect(host.navigations).toHaveLength(1));
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          { projectId: "proj-1", name: "My notes copy", scope: "PROJECT" },
        ]);
      },
    );

    /** @scenario "With the organization's Dashboards area off, a copy from a project's sidebar keeps the board's product" */
    it.each(ROWS)(
      "With the organization's Dashboards area off, a copy from a project's sidebar keeps the board's product: $row",
      async (shown) => {
        const { element, isPinned } = shown;
        const { host, calls, user } = renderRow({
          element,
          isPinned,
          listed: "ORGANIZATION",
          stored: "ORGANIZATION",
          homeProduct: "gateway",
        });

        await user.click(await screen.findByRole("button", { name: "Actions for My notes" }));
        await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

        await waitFor(() => expect(host.navigations).toHaveLength(1));
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          {
            projectId: "proj-1",
            name: "My notes copy",
            scope: "ORGANIZATION",
            homeProduct: "gateway",
          },
        ]);
      },
    );
  });

  describe("given a member who may create dashboards but not edit them", () => {
    /**
     * @scenario "A copy of an Only me board is Only me"
     * @scenario "A dashboard that comes with widgets is refused before anything is written"
     */
    it.each(["PRIVATE", "PROJECT"] as const)("writes no copy of a %s board", async (scope) => {
      const { host, calls, user } = renderRow({
        element: SIDEBAR,
        listed: scope,
        stored: scope,
        permissions: ["analytics:view", "analytics:create"],
      });

      await user.click(await screen.findByRole("button", { name: "Actions for My notes" }));
      await user.click(await screen.findByRole("menuitem", { name: "Duplicate to edit" }));

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.fallbackTitle).toBe("Couldn't duplicate the dashboard");
      // The one write tried is the refused one, so there is no board to remove.
      expect(writes(calls)).toEqual(["boards.createAtScope"]);
      expect(host.navigations).toEqual([]);
    });
  });
});
