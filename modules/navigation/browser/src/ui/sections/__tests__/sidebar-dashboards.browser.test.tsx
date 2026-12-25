/**
 * Where the dashboards sit in each sidebar, with real layout. Analytics draws the rows, so a
 * stand-in takes its place; its own suites cover the first five, "Show all" and the icons.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import {
  DashboardsSidebarStarsToken,
  type ProductDashboardsProps,
  ProductDashboardsToken,
} from "@langwatch/analytics-client";
import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { openOnAWideScreen } from "./sidebar-browser.test-helpers.tsx";
import { answerReads, leaveTheShell, SidebarTestShell } from "./sidebar-shell.test-helpers.tsx";

const LentProduct = ({ product }: ProductDashboardsProps) => (
  <section aria-label="Dashboards">Dashboards of {product}</section>
);
const LentWithoutProduct = () => (
  <section aria-label="Dashboards">Dashboards of no product</section>
);

const declarations = uiDeclarations([
  {
    name: "analytics",
    installation: {
      capabilities: {},
      lends: [
        { token: ProductDashboardsToken, load: async () => ({ default: LentProduct }) },
        { token: DashboardsSidebarStarsToken, load: async () => ({ default: LentWithoutProduct }) },
      ],
    },
  },
]);

beforeEach(async () => {
  await openOnAWideScreen();
  answerReads({
    "featureFlag.isEnabledForEachOrganization": { enabledByOrganizationId: { org_1: true } },
  });
});

afterEach(leaveTheShell);

const ON = { enabled: true, isLoading: false };

function renderAt(pathname: string) {
  const services = createUiHostServicesFromHost({
    route: () => ({ params: {}, query: {}, pathname }),
    navigate: () => void 0,
  });
  renderWithDesignSystem(
    <UiHostServicesContextProvider value={{ ...services, declarations }}>
      <SidebarTestShell
        pathname={pathname}
        readings={{
          permissions: ["virtualKeys:view", "organization:view", "analytics:view"],
          flags: {
            release_dashboards: ON,
            release_ui_ai_gateway_menu_enabled: ON,
            release_ui_ai_governance_enabled: ON,
          },
        }}
      />
    </UiHostServicesContextProvider>,
  );
}

const section = () => screen.findByRole("region", { name: "Dashboards" });

describe("dashboards in the sidebars", () => {
  describe("when a product is open on a wide screen", () => {
    /** @scenario "A product's sidebar lists every dashboard made in it" */
    it.each([
      { pathname: "/demo/traces", product: "llm-ops", lastPage: "Trace Explorer" },
      { pathname: "/coding-agents", product: "me", lastPage: "Configure" },
      { pathname: "/gateway/virtual-keys", product: "gateway", lastPage: "Virtual keys" },
    ])("lists $product's own under its pages", async ({ pathname, product, lastPage }) => {
      renderAt(pathname);

      const dashboards = await section();
      expect(dashboards).toHaveTextContent(`Dashboards of ${product}`);
      const column = screen.getByTestId("sidebar-scroll-region").getBoundingClientRect();
      const drawn = dashboards.getBoundingClientRect();
      expect(drawn.left).toBeGreaterThanOrEqual(column.left);
      expect(drawn.right).toBeLessThanOrEqual(column.right);
      expect(drawn.top).toBeGreaterThanOrEqual(
        screen.getByRole("link", { name: lastPage }).getBoundingClientRect().bottom,
      );
    });
  });

  describe("when Dashboards is open", () => {
    /** @scenario "Dashboards that belong to no product show only in the Dashboards sidebar" */
    it("lists the ones of no product under All dashboards", async () => {
      renderAt("/dashboards");

      const dashboards = await section();
      expect(dashboards).toHaveTextContent("Dashboards of no product");
      expect(dashboards.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        screen.getByRole("link", { name: "All dashboards" }).getBoundingClientRect().bottom,
      );
    });
  });

  describe("when the screen is 390 wide", () => {
    /** @scenario "A product's sidebar lists every dashboard made in it" */
    it("lists them in the full-screen menu, inside the screen", async () => {
      await page.viewport(390, 800);
      renderAt("/demo/traces");
      await userEvent.click(await screen.findByRole("button", { name: "Open navigation menu" }));

      const menu = within(await screen.findByRole("dialog", { name: "Navigation menu" }));
      const dashboards = await menu.findByRole("region", { name: "Dashboards" });
      expect(dashboards).toHaveTextContent("Dashboards of llm-ops");
      expect(dashboards.getBoundingClientRect().right).toBeLessThanOrEqual(390);
    });
  });
});
