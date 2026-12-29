/**
 * @vitest-environment jsdom
 * A dashboard with no product: listed in the Dashboards sidebar and the library alone, its Product
 * cell blank, with no Move. And no screen stars a dashboard any more, whoever starred it before.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { SidebarStarsSection } from "../ui/sections/sidebar-stars-section.tsx";
import { inputsTo, renderLibrary, row } from "./dashboards-library.test-helpers.tsx";

const WITHOUT_PRODUCT = row({
  id: "board-mine",
  name: "My week",
  homeProduct: null,
  scope: "PRIVATE",
  createdById: "user-1",
});
/** Starred before v4, when that is what listed a board in the Dashboards sidebar. */
const STARRED = row({ id: "board-answer", name: "Answer quality", isStarred: true });

afterEach(() => cleanup());

const renderBeside = (
  sidebar: "dashboards" | "llm-ops",
  options: Parameters<typeof renderLibrary>[0] = {},
) =>
  renderLibrary({
    listed: [WITHOUT_PRODUCT, STARRED],
    besides:
      sidebar === "dashboards" ? (
        <SidebarStarsSection />
      ) : (
        <ProductDashboardsSection product="llm-ops" />
      ),
    ...options,
  });

/** The dashboards the sidebar beside the library lists, by name. */
async function listedInSidebar() {
  const list = await screen.findByRole("list", { name: "Dashboards" });
  return within(list)
    .getAllByRole("link")
    .map((link) => link.textContent);
}

/** The library's row for a board, found by its name. */
async function libraryRow(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole("table", { name: "Dashboards" });
  const found = (await within(table).findByText(name)).closest("tr");
  if (!found) throw new Error(`no library row for ${name}`);
  return found;
}

describe("a dashboard with no product", () => {
  /** @scenario "A dashboard with no product is listed only under Dashboards" */
  it("is the only one the Dashboards sidebar lists", async () => {
    renderBeside("dashboards");

    expect(await listedInSidebar()).toEqual(["My week"]);
  });

  /** @scenario "A dashboard with no product is listed only under Dashboards" */
  it("is in no product's sidebar", async () => {
    renderBeside("llm-ops", { listed: [WITHOUT_PRODUCT, { ...STARRED, scope: "ORGANIZATION" }] });

    expect(await listedInSidebar()).toEqual(["Answer quality"]);
  });

  /** @scenario "A dashboard with no product is listed only under Dashboards" */
  it("is in the library with a blank Product cell, and no Move to product", async () => {
    const { user } = renderBeside("dashboards");
    const mine = await libraryRow("My week");

    expect(within(await libraryRow("Answer quality")).getByText("LLM Ops")).toBeVisible();
    for (const product of ["LLM Ops", "Coding agents", "Gateway", "Governance"]) {
      expect(within(mine).queryByText(product)).toBeNull();
    }

    await user.click(within(mine).getByRole("button", { name: "Actions for My week" }));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual(["Rename", "Duplicate", "Delete"]);
  });

  /** @scenario "A board in the Dashboards sidebar opens in Dashboards" */
  it("opens at its own address under Dashboards, marked as the one open", async () => {
    const { host, user } = renderBeside("dashboards", {
      route: { params: { dashboardId: "board-mine" }, query: {} },
    });

    const list = await screen.findByRole("list", { name: "Dashboards" });
    const link = within(list).getByRole("link", { name: /^My week/ });
    expect(link).toHaveAttribute("aria-current", "page");
    await user.click(link);
    expect(host.navigations).toEqual(["/dashboards/board-mine"]);
  });

  /** @scenario "A dashboard made at the top of Dashboards belongs to no product" */
  it("opens the library's New dashboard from the sidebar's \"+\"", async () => {
    const { host, user } = renderBeside("dashboards");
    const section = await screen.findByRole("region", { name: "Dashboards" });

    await user.click(within(section).getByRole("button", { name: "New dashboard" }));

    expect(host.navigations).toEqual(["/dashboards?new=1"]);
  });
});

describe("the star", () => {
  /** @scenario "No screen stars a dashboard" */
  it("is on no row of the library or the sidebar, nor in either menu", async () => {
    const { user, calls } = renderBeside("dashboards");
    const starred = await libraryRow("Answer quality");
    await listedInSidebar();

    expect(document.querySelector(".lucide-star")).toBeNull();
    expect(screen.queryByRole("button", { name: /sidebar$/ })).toBeNull();

    await user.click(within(starred).getByRole("button", { name: "Actions for Answer quality" }));
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(within(menu).getAllByRole("menuitem").length).toBeGreaterThan(0));
    expect(within(menu).queryByText(/star|sidebar/i)).toBeNull();

    // What I starred before stays stored: no screen reads it, and none takes it off.
    expect(inputsTo(calls, "boards.star")).toEqual([]);
    expect(inputsTo(calls, "boards.unstar")).toEqual([]);
  });
});
