/**
 * @vitest-environment jsdom
 * @see modules/insight/specs/insight-inbox.feature
 */

import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { InsightsNavCountToken } from "@langwatch/insight-contract";
import type { NavigationProject } from "@langwatch/navigation-contract";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { WithStubNavigationHost } from "../../../testing.tsx";
import { ProductSidebar } from "../product-sidebar.tsx";

const PROJECT: NavigationProject = { id: "project-1", slug: "demo", name: "Demo" };

/**
 * Stands in for insight's lent unread pill: navigation may not import insight's browser package
 * (ARCHITECTURE.md, dependency direction), so it lends through the real declarations here and
 * insight's own `insights-nav-count` test covers the pill itself.
 */
function LentInsightsCount() {
  return <span data-testid="insights-nav-count">3</span>;
}

const insightLends = uiDeclarations([
  {
    name: "insight",
    installation: {
      capabilities: {},
      lends: [{ token: InsightsNavCountToken, load: async () => ({ default: LentInsightsCount }) }],
    },
  },
]);

/** Navigation's own reads, answered over the testing transport: nothing pending, nothing else. */
async function answerNavigation({ path }: UiProcedureCall): Promise<unknown> {
  if (path === "annotation.getPendingItemsCount") return { count: 0 };
  if (path === "workflow.hasStandalone") return true;
  return null;
}

function renderSidebar({
  surface,
  pathname,
  permissions = ["analytics:view"],
  kind,
  insightsFlag = false,
}: {
  surface: "llm-ops" | "dashboards" | "gateway" | "governance";
  pathname: string;
  permissions?: string[];
  kind?: string;
  insightsFlag?: boolean;
}) {
  const capabilities = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: insightLends,
  };
  const transport = answeringUiTransport(answerNavigation);
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  return renderWithDesignSystem(
    <UiHostServicesContextProvider value={capabilities}>
      <navigationApi.Provider client={transport} queryClient={queryClient}>
        <WithStubNavigationHost
          readings={{
            project: kind ? { ...PROJECT, kind } : PROJECT,
            pathname,
            permissions,
            isLoading: false,
            flags: {
              release_insights: { enabled: insightsFlag, isLoading: false },
            },
            commandBar: { shortcut: "⌘K", open: vi.fn(), trigger: null },
          }}
        >
          <ProductSidebar surface={surface} isCompact={false} />
        </WithStubNavigationHost>
      </navigationApi.Provider>
    </UiHostServicesContextProvider>,
  );
}

afterEach(cleanup);

describe("the Insights entry", () => {
  describe("given release_insights is on and the member holds analytics:view", () => {
    /** @scenario "The LLM Ops side menu holds the one Insights entry with its unread count" */
    it("sits first under Home in the LLM Ops sidebar, with the lent count", async () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", insightsFlag: true });

      const entry = screen.getByRole("link", { name: /^Insights/ });
      expect(screen.getAllByRole("link", { name: /Insights/ })).toHaveLength(1);
      expect(entry).toHaveAttribute("href", "/demo/insights");
      const links = screen.getAllByRole("link");
      expect(links[links.indexOf(entry) - 1]).toBe(screen.getByRole("link", { name: "Home" }));
      expect(await within(entry).findByTestId("insights-nav-count")).toHaveTextContent("3");
    });

    /** @scenario "The Gateway side menu holds no Insights entry" */
    it("is not in the gateway sidebar", async () => {
      renderSidebar({ surface: "gateway", pathname: "/gateway/virtual-keys", insightsFlag: true });

      await screen.findByRole("button", { name: "Quick Search" });
      expect(screen.queryByRole("link", { name: /Insights/ })).toBeNull();
    });

    /**
     * @scenario "The Dashboards area lists Insights first"
     * @scenario "Every Insights entry opens the one Insights page"
     */
    it("leads the Dashboards area's sidebar, opening the same Insights page", async () => {
      renderSidebar({ surface: "dashboards", pathname: "/demo/dashboards", insightsFlag: true });

      await screen.findByRole("button", { name: "Quick Search" });
      const entry = screen.getByRole("link", { name: /^Insights/ });
      expect(entry).toHaveAttribute("href", "/demo/insights");
      expect(screen.getAllByRole("link")[0]).toBe(entry);
    });

    /** @scenario "Every Insights entry opens the one Insights page" */
    it("opens the Insights page of the project LLM Ops opens from Governance", async () => {
      renderSidebar({ surface: "governance", pathname: "/governance", insightsFlag: true });

      await screen.findByRole("button", { name: "Quick Search" });
      const entry = screen.getByRole("link", { name: /^Insights/ });
      expect(entry).toHaveAttribute("href", "/demo/insights");
      const links = screen.getAllByRole("link");
      expect(links[links.indexOf(entry) - 1]).toHaveTextContent("Home");
    });

    /** @scenario "An aggregate project's side menu holds no Insights entry" */
    it("is not in an aggregate project's LLM Ops sidebar", () => {
      renderSidebar({
        surface: "llm-ops",
        pathname: "/demo",
        insightsFlag: true,
        kind: "aggregate",
      });

      expect(screen.queryByRole("link", { name: /Insights/ })).toBeNull();
    });
  });

  describe("given release_insights is off or the member lacks analytics:view", () => {
    /** @scenario "The side menu shows no Insights entry while the flag is off" */
    it.each([
      { case: "the flag is off", insightsFlag: false, permissions: ["analytics:view"] },
      { case: "no analytics:view", insightsFlag: true, permissions: [] },
    ])("draws no Insights entry in the LLM Ops sidebar: $case", ({ insightsFlag, permissions }) => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", insightsFlag, permissions });

      expect(screen.queryByRole("link", { name: /Insights/ })).toBeNull();
    });
  });
});
