/**
 * @vitest-environment jsdom
 * The one way a product's sidebar opens the full Dashboards page: its Dashboards heading or icon,
 * or the row under the first page. Analytics draws the section, so a stand-in takes its place.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { ProductDashboardsToken, type ProductDashboardsProps } from "@langwatch/analytics-client";
import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport } from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { NavigationTeam } from "@langwatch/navigation-contract";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { WithStubNavigationHost } from "../../../testing.tsx";
import { ProductSidebar } from "../product-sidebar.tsx";

const DEMO = { id: "project-1", slug: "demo", name: "Demo" };
const TEAM: NavigationTeam = { id: "team-1", name: "Core", projects: [DEMO] };
const ON = { enabled: true, isLoading: false };

/** Analytics' section, drawing the heading it was handed as a link or as plain words. */
function LentSection({ product, allDashboards }: ProductDashboardsProps) {
  return (
    <section aria-label="Dashboards">
      {allDashboards ? (
        <a href={allDashboards.href} aria-current={allDashboards.isActive ? "page" : void 0}>
          Dashboards
        </a>
      ) : (
        <span>Dashboards</span>
      )}
      <p>The {product} list</p>
    </section>
  );
}

type LoadSection = () => Promise<{ default: typeof LentSection }>;
const loaded: LoadSection = async () => ({ default: LentSection });
const stillLoading: LoadSection = () => new Promise(() => void 0);
const neverLoads: LoadSection = () => Promise.reject(new Error("the section's code is broken"));

function renderSidebar({
  surface = "llm-ops",
  pathname = "/demo",
  permissions = ["analytics:view"],
  isCompact = false,
  isLibraryOpen = true,
  section = loaded,
}: {
  surface?: "llm-ops" | "me" | "gateway" | "governance";
  pathname?: string;
  permissions?: string[];
  isCompact?: boolean;
  /** Dashboards on for the organization, which gives each product its own section. */
  isLibraryOpen?: boolean;
  /** How the lent section loads; `null` while no module lends one. */
  section?: LoadSection | null;
}) {
  const navigate = vi.fn();
  const services = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations([
      {
        name: "analytics",
        installation: {
          capabilities: {},
          lends: section ? [{ token: ProductDashboardsToken, load: section }] : [],
        },
      },
    ]),
  };
  const transport = answeringUiTransport(async ({ path }) => {
    if (path === "featureFlag.isEnabledForEachOrganization") {
      return { enabledByOrganizationId: { "organization-1": isLibraryOpen } };
    }
    if (path === "annotation.getPendingItemsCount") return { count: 0 };
    return path === "workflow.hasStandalone" ? true : null;
  });
  renderWithDesignSystem(
    <UiHostServicesContextProvider value={services}>
      <navigationApi.Provider
        client={transport}
        queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
      >
        <WithStubNavigationHost
          actions={{ navigate }}
          readings={{
            organization: { id: "organization-1", name: "ACME", teams: [TEAM] },
            openableTeams: [TEAM],
            project: DEMO,
            pathname,
            permissions,
            flags: { release_dashboards: ON },
            commandBar: { shortcut: "⌘K", open: () => void 0, trigger: null },
          }}
        >
          <ProductSidebar surface={surface} isCompact={isCompact} />
        </WithStubNavigationHost>
      </navigationApi.Provider>
    </UiHostServicesContextProvider>,
  );
  return { navigate };
}

afterEach(cleanup);

const section = () => screen.findByRole("region", { name: "Dashboards" });
const dashboardsLinks = () => screen.queryAllByRole("link", { name: "Dashboards" });
/** The Dashboards row sits right under the product's first page; the heading never does. */
const nameUnderHome = () => {
  const links = screen.getAllByRole("link");
  const home = links.findIndex((link) => link.getAttribute("aria-label") === "Home");
  return links[home + 1]?.getAttribute("aria-label");
};
/** The product's own entries from top to bottom, without the search and the utilities. */
const menuOrder = () =>
  within(screen.getByTestId("sidebar-scroll-region"))
    .getAllByRole("link")
    .map((link) => link.getAttribute("aria-label") ?? link.textContent);
const pointAtTheSidebar = () => fireEvent.mouseEnter(screen.getByTestId("product-sidebar"));

describe("the way to the full Dashboards page in a product's sidebar", () => {
  describe("given an open sidebar that lists the product's dashboards", () => {
    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it.each([
      { surface: "llm-ops", pathname: "/demo" },
      { surface: "me", pathname: "/coding-agents" },
      { surface: "gateway", pathname: "/gateway/virtual-keys" },
      { surface: "governance", pathname: "/governance" },
    ] as const)("is the heading in $surface, with no second entry", async (place) => {
      renderSidebar(place);

      const heading = within(await section()).getByRole("link", { name: "Dashboards" });
      expect(heading).toHaveAttribute("href", "/dashboards");
      expect(heading).not.toHaveAttribute("aria-current");
      expect(dashboardsLinks()).toEqual([heading]);
    });

    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it("marks the heading while a dashboard of the project is open", async () => {
      renderSidebar({ pathname: "/demo/dashboards/team-spend" });

      expect(within(await section()).getByRole("link", { name: "Dashboards" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });
  });

  describe("given the section's code is still loading, or won't load", () => {
    /** @scenario "A product's Dashboards heading opens the full Dashboards page" */
    it.each([
      { state: "loading", load: stillLoading },
      { state: "broken", load: neverLoads },
    ])("is the heading already while it is $state, never the row", async ({ load }) => {
      const { navigate } = renderSidebar({ section: load });

      const heading = await screen.findByRole("link", { name: "Dashboards" });
      expect(dashboardsLinks()).toEqual([heading]);
      expect(nameUnderHome()).not.toBe("Dashboards");
      fireEvent.click(heading);
      expect(navigate).toHaveBeenCalledWith("/dashboards");
    });
  });

  describe("given the sidebar shows only its icons", () => {
    /** @scenario "The icon column keeps Dashboards where the open menu has it" */
    it.each([
      { surface: "llm-ops", pathname: "/demo" },
      { surface: "me", pathname: "/coding-agents" },
    ] as const)("is the last icon in $surface, as in the open menu", async (place) => {
      renderSidebar(place);
      await section();
      const openOrder = menuOrder();
      expect(openOrder.at(-1)).toBe("Dashboards");
      cleanup();

      renderSidebar({ ...place, isCompact: true });

      const icon = await screen.findByRole("link", { name: "Dashboards" });
      expect(icon).toHaveAttribute("href", "/dashboards");
      await waitFor(() => expect(menuOrder()).toEqual(openOrder));
      expect(screen.queryByRole("region", { name: "Dashboards" })).toBeNull();
    });

    /** @scenario "The icon column keeps Dashboards where the open menu has it" */
    it("gives its place to the heading while the menu is out over the page", async () => {
      renderSidebar({ isCompact: true });
      await screen.findByRole("link", { name: "Dashboards" });
      const iconOrder = menuOrder();

      pointAtTheSidebar();

      const heading = within(await section()).getByRole("link", { name: "Dashboards" });
      expect(dashboardsLinks()).toEqual([heading]);
      expect(menuOrder()).toEqual(iconOrder);
    });

    /** @scenario "The icon column keeps Dashboards where the open menu has it" */
    it("stays under a reader who tabbed to it until they move on", async () => {
      renderSidebar({ isCompact: true });
      const icon = await screen.findByRole("link", { name: "Dashboards" });
      act(() => icon.focus());

      pointAtTheSidebar();
      const heading = within(await section()).getByRole("link", { name: "Dashboards" });
      expect(icon).toHaveFocus();

      act(() => heading.focus());
      await waitFor(() => expect(dashboardsLinks()).toEqual([heading]));
      expect(heading).toHaveFocus();
    });

    /** @scenario "The icon column shows a thin line where a group's heading was" */
    it("shows a line for an open group and an arrow for a folded one", async () => {
      renderSidebar({ isCompact: true });
      await screen.findByRole("link", { name: "Dashboards" });

      const open = screen.getByRole("button", { name: "Collapse Observe" });
      expect(open).toHaveAttribute("tabindex", "-1");
      expect(within(open).getByTestId("sidebar-icon-divider")).toBeInTheDocument();
      const folded = screen.getByRole("button", { name: "Expand Build" });
      expect(folded).not.toHaveAttribute("tabindex");
      expect(folded.querySelector("svg")).not.toBeNull();
    });

    /**
     * @scenario "The icon column keeps Dashboards where the open menu has it"
     * @scenario "The icon column shows a thin line where a group's heading was"
     */
    it("keeps the column as it was where Dashboards is on for the project alone", async () => {
      renderSidebar({ isCompact: true, isLibraryOpen: false });
      await screen.findByRole("link", { name: "Dashboards" });

      expect(nameUnderHome()).toBe("Dashboards");
      expect(screen.queryByTestId("sidebar-icon-divider")).toBeNull();
      expect(screen.getByRole("button", { name: "Collapse Observe" })).not.toHaveAttribute(
        "tabindex",
      );
    });
  });

  describe("given a sidebar with no section of the product's own", () => {
    /** @scenario "The Dashboards entry stays where no heading can open the page" */
    it.each([
      { why: "no module lends it", options: { section: null }, href: "/dashboards" },
      {
        why: "Dashboards is on for the project alone",
        options: { isLibraryOpen: false },
        href: "/demo/dashboards",
      },
    ])("is the row where $why", async ({ options, href }) => {
      renderSidebar(options);

      expect(await screen.findByRole("link", { name: "Dashboards" })).toHaveAttribute("href", href);
      expect(nameUnderHome()).toBe("Dashboards");
      expect(screen.queryByRole("region", { name: "Dashboards" })).toBeNull();
    });
  });

  describe("given a member who can't reach Dashboards", () => {
    /** @scenario "The Dashboards entry stays where no heading can open the page" */
    it("is nowhere, and the section's heading is plain words", async () => {
      renderSidebar({ surface: "governance", pathname: "/governance", permissions: [] });

      expect(within(await section()).getByText("Dashboards")).toBeInTheDocument();
      expect(dashboardsLinks()).toEqual([]);
    });
  });
});
