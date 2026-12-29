/**
 * @vitest-environment jsdom
 * The heading of a product's Dashboards section, over the real tRPC hooks: a link to the full page
 * where navigation hands it one, whatever became of the list's read.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const LIBRARY = { href: "/dashboards", isActive: false };

const ANSWERS: Readonly<Record<string, unknown>> = {
  "boards.listStarred": [],
  "boards.storeProjects": [],
  "boards.getAll": [],
  "boards.sidebarOrder": { dashboardIds: [] },
  "boards.sidebarPlacements": { sidebars: [] },
  "organization.getScopeGraph": [],
};

function render({
  allDashboards,
  list = () => Promise.resolve([]),
}: {
  allDashboards?: typeof LIBRARY;
  /** What the read of the organization's dashboards answers. */
  list?: () => Promise<unknown>;
}) {
  const host = new StubAnalyticsHost();
  renderDashboards({
    element: <ProductDashboardsSection product="gateway" allDashboards={allDashboards} />,
    host,
    answer: (call: UiProcedureCall) => {
      if (call.path === "boards.listInOrganization") return list();
      return call.path in ANSWERS ? Promise.resolve(ANSWERS[call.path]) : NO_PROCEDURES(call);
    },
  });
  return { host, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

const headingLink = () => screen.findByRole("link", { name: "Dashboards" });

describe("the heading of a product's Dashboards section", () => {
  describe("given navigation hands it the full Dashboards page", () => {
    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it("is a link the keyboard reaches and opens, with a tooltip", async () => {
      const { host, user } = render({ allDashboards: LIBRARY });
      await screen.findByText("No dashboards yet");
      const heading = await headingLink();
      expect(heading).toHaveAttribute("href", "/dashboards");

      await user.tab();
      expect(heading).toHaveFocus();
      expect(await screen.findByRole("tooltip")).toHaveTextContent("All dashboards");

      await user.keyboard("{Enter}");
      expect(host.navigations).toEqual(["/dashboards"]);
    });

    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it("is marked while the full page is open", async () => {
      render({ allDashboards: { ...LIBRARY, isActive: true } });

      expect(await headingLink()).toHaveAttribute("aria-current", "page");
    });

    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it.each([
      { state: "loads", list: () => new Promise<unknown>(() => void 0) },
      { state: "has failed", list: () => Promise.reject(new Error("no list")) },
    ])("still opens it while the list $state", async ({ list }) => {
      render({ allDashboards: LIBRARY, list });

      expect(await headingLink()).toHaveAttribute("href", "/dashboards");
      expect(screen.queryByText("No dashboards yet")).toBeNull();
    });
  });

  describe("given a member who can't reach the full page", () => {
    /** @scenario "The Dashboards entry stays where no heading can open the page" */
    it("is plain words", async () => {
      render({});

      const section = within(await screen.findByRole("region", { name: "Dashboards" }));
      expect(section.getByText("Dashboards")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Dashboards" })).toBeNull();
    });
  });
});
