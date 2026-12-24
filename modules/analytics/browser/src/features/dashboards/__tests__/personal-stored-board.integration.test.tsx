/**
 * @vitest-environment jsdom
 * A shared board at another project's address: one in my own personal project keeps reading it.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardHomeProduct } from "@langwatch/dashboard-contract";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
const OWNER = { id: "proj-owner", slug: "owner-def456", name: "Ada's project" };

function openInShop({
  ownerProject,
  homeProduct = "llm-ops",
}: {
  ownerProject: Record<string, unknown> | null;
  homeProduct?: DashboardHomeProduct;
}) {
  const calls: UiProcedureCall[] = [];
  const board = {
    ...HOME_BOARD,
    homeProduct,
    id: "board-1",
    projectId: OWNER.id,
    name: "Weekly review",
    description: null,
    createdById: "someone",
    scope: "ORGANIZATION",
    organizationId: "org-1",
    isStarred: false,
    updatedAt: new Date("2026-01-01"),
  };
  renderDashboards({
    element: <DashboardBoardScreen />,
    host: new StubAnalyticsHost({
      flags: { release_dashboards: true },
      project: { ...SHOP, hasFirstMessage: true },
      route: { params: { dashboardId: board.id }, query: {} },
      pathname: `/${SHOP.slug}/dashboards/${board.id}`,
    }),
    answer: (call) => {
      calls.push(call);
      if (call.path === "boards.getAll") {
        const { projectId } = call.input as { projectId: string };
        // The project that stores the board lists it at home, with no owner named.
        const owner = projectId === OWNER.id ? null : ownerProject;
        return Promise.resolve([{ ...board, ownerProject: owner }]);
      }
      if (call.path === "boards.listStarred") return Promise.resolve([]);
      if (call.path === "dashboardWidgets.list") return Promise.resolve([]);
      return NO_PROCEDURES(call);
    },
  });
  /** The projects the board's widgets were read in, once each. */
  const widgetsReadIn = () => [
    ...new Set(
      calls
        .filter(({ path }) => path === "dashboardWidgets.list")
        .map(({ input }) => (input as { projectId: string }).projectId),
    ),
  ];
  return { widgetsReadIn };
}

afterEach(cleanup);

describe("given a shared board opened at Shop's address", () => {
  describe("when my own personal project stores it", () => {
    /** @scenario "A shared board stored in my personal project keeps reading it" */
    it.each<DashboardHomeProduct>(["llm-ops", "me"])(
      "reads my personal project and says so, never Shop, homed in %s",
      async (homeProduct) => {
        const { widgetsReadIn } = openInShop({
          homeProduct,
          ownerProject: { ...OWNER, isOwnPersonal: true },
        });

        expect(await screen.findByLabelText(`Data from ${OWNER.name}`)).toBeVisible();
        await waitFor(() => expect(widgetsReadIn()).toEqual([OWNER.id]));
        expect(screen.queryByLabelText(`Data from ${SHOP.name}`)).toBeNull();
      },
    );
  });

  describe("when a colleague's personal project I may not read stores it", () => {
    /** @scenario "A shared board stored in a colleague's personal project reads the project in view" */
    it("reads Shop and names nothing of the colleague's project", async () => {
      const { widgetsReadIn } = openInShop({ ownerProject: null });

      expect(await screen.findByLabelText(`Data from ${SHOP.name}`)).toBeVisible();
      await waitFor(() => expect(widgetsReadIn()).toEqual([SHOP.id]));
      expect(screen.queryByText(new RegExp(OWNER.name))).toBeNull();
    });
  });

  describe("when a project the organization shares stores it", () => {
    it("reads the project in view, not its owner", async () => {
      const { widgetsReadIn } = openInShop({ ownerProject: OWNER });

      expect(await screen.findByLabelText(`Data from ${SHOP.name}`)).toBeVisible();
      await waitFor(() => expect(widgetsReadIn()).toEqual([SHOP.id]));
    });
  });
});
