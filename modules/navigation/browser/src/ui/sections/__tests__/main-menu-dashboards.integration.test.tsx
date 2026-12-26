/**
 * @vitest-environment jsdom
 * @see modules/dashboard/specs/dashboards-v1.feature
 * @see modules/navigation/specs/product-sidebars.feature
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import {
  DashboardsSidebarStarsToken,
  ProductDashboardsToken,
  type ProductDashboardsProps,
  SavedDashboardsToken,
  type SavedDashboardsProps,
  StarredDashboardsToken,
  type StarredDashboardsProps,
} from "@langwatch/analytics-client";
import { uiDeclarations, type UiDeclarations } from "@langwatch/browser-host/declarations";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const declarations: { current: UiDeclarations | undefined } = vi.hoisted(() => ({
  current: undefined,
}));

/** `release_dashboards` as each project resolves it; `fallback` for a project not named. */
const dashboardsRelease: {
  byProject: Readonly<Record<string, boolean>>;
  fallback: boolean;
} = vi.hoisted(() => ({ byProject: {}, fallback: false }));

/** Whether Dashboards is on for the organization, which opens its area. */
const organizationLibrary: { open: boolean } = vi.hoisted(() => ({ open: true }));

/**
 * The reader's own permissions as each project resolves them; `fallback` for a project not named.
 */
const grants: {
  byProject: Readonly<Record<string, readonly string[]>>;
  fallback: readonly string[];
} = vi.hoisted(() => ({ byProject: {}, fallback: [] }));

vi.mock("@langwatch/browser-host/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUiDeclarations: () => declarations.current,
}));

/** The server's flag answer per project; a read this browser's `?ff_` override holds gets none. */
vi.mock("@langwatch/api/web", async (importOriginal) => {
  const original = await importOriginal<{ createModuleApi: () => object }>();
  const featureFlag = {
    isEnabled: {
      useQuery: (
        { flag, projectId }: { flag: string; projectId?: string | null },
        { enabled }: { enabled: boolean },
      ) => ({
        data: enabled
          ? {
              enabled:
                flag === "release_dashboards" &&
                (dashboardsRelease.byProject[projectId ?? ""] ?? dashboardsRelease.fallback),
            }
          : undefined,
        isLoading: false,
      }),
    },
  };
  return {
    ...original,
    createModuleApi: () =>
      new Proxy(original.createModuleApi(), {
        get: (target, key) => (key === "featureFlag" ? featureFlag : Reflect.get(target, key)),
      }),
  };
});

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    workflow: { hasStandalone: { useQuery: () => ({ data: true }) } },
    annotation: { getPendingItemsCount: { useQuery: () => ({ data: { count: 0 } }) } },
    personalWorkspaceFeatures: { get: { useQuery: () => ({}) } },
    limits: { getUsage: { useQuery: () => ({}) } },
    ops: { getBadgeCounts: { useQuery: () => ({}) } },
    featureFlag: {
      isEnabledForEachOrganization: {
        useQuery: ({ flag }: { flag: string }) => ({
          data: {
            enabledByOrganizationId: {
              "organization-1": flag === "release_dashboards" && organizationLibrary.open,
            },
          },
          isLoading: false,
        }),
      },
    },
    authz: {
      effectivePermissions: {
        useQuery: ({ projectId }: { projectId: string }) => ({
          data: { permissions: grants.byProject[projectId] ?? grants.fallback },
        }),
      },
    },
  },
}));

import {
  applyFeatureFlagOverridesFromSearch,
  clearAllFeatureFlagOverrides,
} from "@langwatch/feature-flag-client";
import type {
  NavigationOrganization,
  NavigationProject,
  NavigationTeam,
} from "@langwatch/navigation-contract";

import { WithStubNavigationHost } from "../../../testing.tsx";
import { ProductSidebar } from "../product-sidebar.tsx";

const PROJECT: NavigationProject = { id: "project-1", slug: "demo", name: "Demo" };
const SHOP: NavigationProject = { id: "project-shop", slug: "shop", name: "Shop" };
const PERSONAL: NavigationProject = {
  id: "project-mine",
  slug: "my-workspace",
  name: "My workspace",
  isPersonal: true,
};
const SHOP_TEAM: NavigationTeam = { id: "team-shop", name: "Shop team", projects: [SHOP] };
const PERSONAL_TEAM: NavigationTeam = {
  id: "team-mine",
  name: "My workspace",
  isPersonal: true,
  projects: [PERSONAL],
};
const ORGANIZATION: NavigationOrganization = {
  id: "organization-1",
  name: "Demo organization",
  teams: [],
};

/** Stands in for analytics' lent saved-dashboards list, echoing the address it was told is open. */
function LentSavedDashboards({ openPath }: SavedDashboardsProps) {
  return <div data-testid="saved-dashboards">Saved dashboards open:{openPath || "none"}</div>;
}

/** Stands in for analytics' lent pinned section, echoing the project it was handed. */
function LentStarredDashboards({ project }: StarredDashboardsProps) {
  return (
    <div data-testid="starred-dashboards">
      {project ? `Pinned dashboards in ${project.name}` : "Pinned dashboards"}
    </div>
  );
}

/** Stands in for analytics' lent product Dashboards section, echoing its product and its link. */
function LentProductDashboards({ product, allDashboards }: ProductDashboardsProps) {
  return (
    <div data-testid="product-dashboards">
      {allDashboards ? <a href={allDashboards.href}>Dashboards</a> : "Dashboards"} of {product}
    </div>
  );
}

/** Stands in for analytics' lent section of the boards that belong to no product. */
function LentWithoutProduct() {
  return <div data-testid="no-product-dashboards">Dashboards of no product</div>;
}

const analyticsLends = uiDeclarations([
  {
    name: "analytics",
    installation: {
      capabilities: {},
      lends: [
        { token: ProductDashboardsToken, load: async () => ({ default: LentProductDashboards }) },
        { token: DashboardsSidebarStarsToken, load: async () => ({ default: LentWithoutProduct }) },
        { token: SavedDashboardsToken, load: async () => ({ default: LentSavedDashboards }) },
        { token: StarredDashboardsToken, load: async () => ({ default: LentStarredDashboards }) },
      ],
    },
  },
]);

function renderSidebar({
  surface,
  pathname,
  permissions = ["analytics:view"],
  dashboardsFlag = true,
  dashboardsLoading = false,
  organizationLoading = false,
  kind,
  project = kind ? { ...PROJECT, kind } : PROJECT,
  openableTeams,
  rememberedProjectSlug,
  dashboardsFlagByProject = {},
  permissionsByProject = {},
  organization = ORGANIZATION,
  insightsFlag = false,
  currentUserId,
}: {
  surface: "llm-ops" | "dashboards" | "gateway" | "governance" | "me" | "settings";
  pathname: string;
  /** The page's own grants, and the grants in any project not named below. */
  permissions?: string[];
  /** The reader's own grants in a named project, by project id. */
  permissionsByProject?: Readonly<Record<string, readonly string[]>>;
  /** `release_dashboards` for the page's own scope, and for any project not named below. */
  dashboardsFlag?: boolean;
  /** `release_dashboards` resolved for a named project, by project id. */
  dashboardsFlagByProject?: Readonly<Record<string, boolean>>;
  dashboardsLoading?: boolean;
  organizationLoading?: boolean;
  kind?: string;
  project?: NavigationProject;
  openableTeams?: readonly NavigationTeam[];
  rememberedProjectSlug?: string;
  /** `null` while the page's organization has not arrived. */
  organization?: NavigationOrganization | null;
  insightsFlag?: boolean;
  currentUserId?: string;
}) {
  declarations.current = analyticsLends;
  dashboardsRelease.byProject = dashboardsFlagByProject;
  dashboardsRelease.fallback = dashboardsFlag;
  grants.byProject = permissionsByProject;
  grants.fallback = permissions;
  return renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{
        project,
        pathname,
        permissions,
        isLoading: organizationLoading,
        ...(organization ? { organization } : {}),
        ...(openableTeams ? { openableTeams } : {}),
        ...(rememberedProjectSlug ? { rememberedProjectSlug } : {}),
        ...(currentUserId ? { currentUserId } : {}),
        flags: {
          release_dashboards: { enabled: dashboardsFlag, isLoading: dashboardsLoading },
          release_insights: { enabled: insightsFlag, isLoading: false },
        },
        commandBar: { shortcut: "⌘K", open: vi.fn(), trigger: null },
      }}
    >
      <ProductSidebar surface={surface} isCompact={false} />
    </WithStubNavigationHost>,
  );
}

afterEach(() => {
  cleanup();
  clearAllFeatureFlagOverrides();
  declarations.current = undefined;
  organizationLibrary.open = true;
});

describe("the Dashboards sidebar in the organization's library", () => {
  describe("given the library is open", () => {
    /**
     * @scenario "The Dashboards sidebar at org level"
     * @scenario "No sidebar has a Starred dashboards group"
     */
    it("lists All dashboards as current, with no Templates and no starred group", async () => {
      renderSidebar({ surface: "dashboards", pathname: "/dashboards" });

      expect(screen.getByRole("button", { name: "Quick Search" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "All dashboards" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("link", { name: "Templates" })).toBeNull();
      expect(screen.queryByText(/Starred/)).toBeNull();
      expect(screen.queryByTestId("saved-dashboards")).toBeNull();
      await expectNoSection();
    });

    /** @scenario "Dashboards that belong to no product show only in the Dashboards sidebar" */
    it("lists the dashboards of no product right under All dashboards", async () => {
      organizationLibrary.open = true;
      renderSidebar({ surface: "dashboards", pathname: "/dashboards" });

      const allDashboards = screen.getByRole("link", { name: "All dashboards" });
      const section = await screen.findByTestId("no-product-dashboards");
      expect(allDashboards.compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  describe("given a board open at its Dashboards address", () => {
    /**
     * @scenario "A board opens in the chrome of the sidebar I opened it from"
     * @scenario 'A board opened at "/dashboards/<id>" draws the Dashboards chrome'
     */
    it("lists All dashboards and the dashboards of no product, not a product's section", async () => {
      organizationLibrary.open = true;
      renderSidebar({ surface: "dashboards", pathname: "/dashboards/team-spend" });

      expect(screen.getByRole("link", { name: "All dashboards" })).not.toHaveAttribute(
        "aria-current",
      );
      expect(await screen.findByTestId("no-product-dashboards")).toBeInTheDocument();
      expect(screen.queryByTestId("product-dashboards")).toBeNull();
    });
  });
});

describe("the LLM Ops sidebar", () => {
  describe("given the dashboards flag is on and the member holds analytics:view", () => {
    /** @scenario "Insights sits under the first page of every product, and Dashboards heads its list" */
    it("carries a Dashboards entry right under Home and no saved-dashboards list", () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      const links = screen.getAllByRole("link");
      const dashboards = screen.getByRole("link", { name: "Dashboards" });
      expect(dashboards).toHaveAttribute("href", "/demo/dashboards");
      expect(links[links.indexOf(dashboards) - 1]).toHaveTextContent("Home");
      expect(screen.queryByTestId("saved-dashboards")).toBeNull();
    });
  });

  describe("given the Analytics entry", () => {
    /** @scenario "AC3b The LLM Ops sidebar holds no Analytics entry when the project can reach Dashboards" */
    it("draws no Analytics entry beside the Dashboards entry when Dashboards is reachable", () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(screen.queryByRole("link", { name: "Analytics" })).toBeNull();
      expect(screen.getByRole("link", { name: "Dashboards" })).toHaveAttribute(
        "href",
        "/demo/dashboards",
      );
    });

    /** @scenario "AC3k The Analytics entry waits for the Dashboards answer" */
    it("shows no Analytics entry while the flag is still loading", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", dashboardsLoading: true });

      expect(screen.queryByRole("link", { name: "Analytics" })).toBeNull();
    });

    /** @scenario "AC3p The Analytics entry waits for the permission read as well" */
    it("shows no Analytics entry while the grant is still being read", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", organizationLoading: true });

      expect(screen.queryByRole("link", { name: "Analytics" })).toBeNull();
    });

    /** @scenario "AC3p The Analytics entry waits for the permission read as well" */
    it("never shows the analytics address on a project switch before the grant settles", () => {
      const view = renderSidebar({
        surface: "llm-ops",
        pathname: "/demo",
        permissions: [],
        organizationLoading: true,
      });
      const seen = () =>
        screen.queryByRole("link", { name: "Analytics" })?.getAttribute("href") ?? null;
      expect(seen()).toBeNull();

      view.unmount();
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });
      expect(seen()).toBeNull();
    });

    /** @scenario "AC3q An aggregate project keeps the Analytics entry on analytics" */
    it("keeps an aggregate project on analytics even when Dashboards is reachable", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo/analytics", kind: "aggregate" });

      const link = screen.getByRole("link", { name: "Analytics" });
      expect(link).toHaveAttribute("href", "/demo/analytics");
      expect(link).toHaveAttribute("aria-current", "page");
    });

    /** @scenario "AC3m A legacy analytics page shows no Analytics entry when the project can reach Dashboards" */
    it("draws no Analytics entry on a legacy analytics page when Dashboards is reachable", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo/analytics" });

      expect(screen.queryByRole("link", { name: "Analytics" })).toBeNull();
    });

    /** @scenario "AC3n The Analytics entry is marked active on a legacy analytics page when it leads to analytics" */
    it("is marked active on a legacy analytics page when it leads to analytics", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo/analytics", dashboardsFlag: false });

      expect(screen.getByRole("link", { name: "Analytics" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });

    /** @scenario "AC3h The Analytics entry opens analytics when Dashboards is out of reach" */
    it("opens analytics with no pill when Dashboards is not reachable", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", dashboardsFlag: false });

      const link = screen.getByRole("link", { name: "Analytics" });
      expect(link).toHaveAttribute("href", "/demo/analytics");
      expect(within(link).queryByText("Legacy")).toBeNull();
    });
  });
});

describe("the other products' sidebars once the organization's Dashboards area is on", () => {
  const otherProducts = [
    { surface: "gateway", pathname: "/gateway/virtual-keys", project: SHOP },
    { surface: "me", pathname: "/coding-agents", project: PERSONAL },
    { surface: "governance", pathname: "/governance", project: SHOP },
  ] as const;
  const shopRemembered = {
    openableTeams: [PERSONAL_TEAM, SHOP_TEAM],
    rememberedProjectSlug: "shop",
  } as const;

  describe("given the area is on, in each product", () => {
    /**
     * @scenario "Each product's sidebar lists its own boards"
     * @scenario "No sidebar has a Starred dashboards group"
     */
    it.each(otherProducts)(
      "lists $surface's own boards, with no starred group and no project's section",
      async ({ surface, pathname, project }) => {
        renderSidebar({ surface, pathname, project, ...shopRemembered });

        expect(await screen.findByTestId("product-dashboards")).toHaveTextContent(
          `Dashboards of ${surface}`,
        );
        expect(screen.queryByText(/Starred/)).toBeNull();
      },
    );

    /**
     * @scenario "The LLM Ops section in a project lists the same boards, filtered"
     * @scenario "No sidebar has a Starred dashboards group"
     */
    it("lists LLM Ops's own boards in place of the project's pinned section", async () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(await screen.findByTestId("product-dashboards")).toHaveTextContent(
        "Dashboards of llm-ops",
      );
      expect(screen.queryByText(/Starred/)).toBeNull();
    });
  });
});

/** The lent section loads asynchronously, so its absence is only proven after a wait. */
async function expectNoSection() {
  await expect(screen.findByTestId("product-dashboards", {}, { timeout: 300 })).rejects.toThrow(
    "Unable to find an element",
  );
}

describe("the Dashboards section analytics lends", () => {
  describe("given a member who cannot reach Dashboards, in LLM Ops", () => {
    /** @scenario "Each product's sidebar lists its own boards" */
    it("draws no section", async () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", permissions: [] });

      await expectNoSection();
    });
  });

  describe("given Dashboards is off for the organization and for the project, in LLM Ops", () => {
    /** @scenario "Each product's sidebar lists its own boards" */
    it("draws no section", async () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "llm-ops", pathname: "/demo", dashboardsFlag: false });

      await expectNoSection();
      expect(screen.queryByTestId("starred-dashboards")).toBeNull();
    });
  });
});

describe("a project-targeted rollout of Dashboards with the organization's read off", () => {
  describe("given the Dashboards sidebar at the project's Dashboards address", () => {
    /** @scenario "A project-targeted rollout with the organization read off still lists that project's boards and a plus in the sidebar" */
    it("lists the project's boards, marking the open one, with no All dashboards", async () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "dashboards", pathname: "/demo/dashboards/agent-flight-deck" });

      expect(await screen.findByTestId("saved-dashboards")).toHaveTextContent(
        "open:agent-flight-deck",
      );
      expect(screen.queryByRole("link", { name: "All dashboards" })).toBeNull();
      expect(screen.queryByTestId("no-product-dashboards")).toBeNull();
    });
  });

  describe("given the LLM Ops sidebar in that project", () => {
    /** @scenario "A project-targeted rollout with the organization read off still lists that project's boards and a plus in the sidebar" */
    it("shows the project's own Dashboards section, not a product's", async () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
        "Pinned dashboards",
      );
      await expectNoSection();
    });
  });

  describe("given a member who may create dashboards in the project", () => {
    /** @scenario "A project-targeted rollout with the organization read off still lists that project's boards and a plus in the sidebar" */
    it("places the list and the section that draw the plus, over the project in scope", async () => {
      // Analytics draws the "+" from the project's analytics:create; navigation places the
      // section and hands it no other project, so it reads the one in scope.
      organizationLibrary.open = false;
      const mayCreate = ["analytics:view", "analytics:create"];
      renderSidebar({
        surface: "dashboards",
        pathname: "/demo/dashboards",
        permissions: mayCreate,
      });
      expect(await screen.findByTestId("saved-dashboards")).toHaveTextContent(
        "Saved dashboards open:none",
      );
      cleanup();

      renderSidebar({ surface: "llm-ops", pathname: "/demo", permissions: mayCreate });
      expect((await screen.findByTestId("starred-dashboards")).textContent).toBe(
        "Pinned dashboards",
      );
      await expectNoSection();
    });
  });

  describe("given a member who cannot reach Dashboards in the project", () => {
    /** @scenario "A project-targeted rollout with the organization read off still lists that project's boards and a plus in the sidebar" */
    it("draws neither the list nor the section", async () => {
      organizationLibrary.open = false;
      renderSidebar({ surface: "dashboards", pathname: "/demo/dashboards", permissions: [] });
      await expect(screen.findByTestId("saved-dashboards", {}, { timeout: 300 })).rejects.toThrow(
        "Unable to find an element",
      );
      cleanup();

      renderSidebar({ surface: "llm-ops", pathname: "/demo", permissions: [] });
      await expect(screen.findByTestId("starred-dashboards", {}, { timeout: 300 })).rejects.toThrow(
        "Unable to find an element",
      );
    });
  });

  describe("given the organization's area is open", () => {
    /** @scenario "A project-targeted rollout with the organization read off still lists that project's boards and a plus in the sidebar" */
    it("keeps the library's sidebar and the product's section instead", async () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(await screen.findByTestId("product-dashboards")).toBeInTheDocument();
      expect(screen.queryByTestId("starred-dashboards")).toBeNull();
    });
  });
});

describe("the Dashboards section outside LLM Ops with the organization's read off", () => {
  /** Gateway stands on the remembered project; Coding agents on the member's own workspace. */
  const outsideLlmOps = [
    { surface: "gateway", pathname: "/gateway/virtual-keys", project: SHOP },
    { surface: "me", pathname: "/coding-agents", project: PERSONAL },
  ] as const;

  beforeEach(() => {
    organizationLibrary.open = false;
  });

  describe("given a member who can reach Dashboards, in Gateway or Coding agents", () => {
    /** @scenario "Gateway and Coding agents show the Dashboards section of the project LLM Ops opens" */
    it.each(outsideLlmOps)(
      "hands the section the project LLM Ops opens, in $surface",
      async ({ surface, pathname, project }) => {
        renderSidebar({
          surface,
          pathname,
          project,
          openableTeams: [PERSONAL_TEAM, SHOP_TEAM],
          rememberedProjectSlug: "shop",
        });

        expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
          "Pinned dashboards in Shop",
        );
      },
    );
  });

  describe("given the same member, in Governance", () => {
    /** @scenario "Gateway and Coding agents show the Dashboards section of the project LLM Ops opens" */
    it("draws no section", async () => {
      renderSidebar({ surface: "governance", pathname: "/governance" });

      await expectNoStarredSection();
      await expectNoSection();
    });
  });

  describe("given a member who cannot reach Dashboards, in Gateway or Coding agents", () => {
    /** @scenario "Gateway and Coding agents show the Dashboards section of the project LLM Ops opens" */
    it.each(outsideLlmOps)("draws no section in $surface", async ({ surface, pathname }) => {
      renderSidebar({ surface, pathname, permissions: [] });

      await expectNoStarredSection();
    });
  });

  describe("given no project LLM Ops could open", () => {
    /** @scenario "Gateway and Coding agents show the Dashboards section of the project LLM Ops opens" */
    it("draws no section in Coding agents", async () => {
      renderSidebar({
        surface: "me",
        pathname: "/coding-agents",
        project: PERSONAL,
        openableTeams: [PERSONAL_TEAM],
      });

      await expectNoStarredSection();
    });
  });

  describe("given Coding agents on the member's own workspace, with LLM Ops opening Shop", () => {
    const codingAgents = {
      surface: "me",
      pathname: "/coding-agents",
      project: PERSONAL,
      openableTeams: [PERSONAL_TEAM, SHOP_TEAM],
      rememberedProjectSlug: "shop",
    } as const;

    describe("when Dashboards is released for the workspace but not for Shop", () => {
      /** @scenario "In Gateway or Coding agents, the Dashboards section follows the named project's release flag" */
      it("draws no section, so no '+' makes a board Shop's Dashboards cannot open", async () => {
        renderSidebar({
          ...codingAgents,
          dashboardsFlag: true,
          dashboardsFlagByProject: { [PERSONAL.id]: true, [SHOP.id]: false },
        });

        await expectNoStarredSection();
      });
    });

    describe("when Dashboards is released for Shop but not for the workspace", () => {
      /** @scenario "In Gateway or Coding agents, the Dashboards section follows the named project's release flag" */
      it("hands the section Shop", async () => {
        renderSidebar({
          ...codingAgents,
          dashboardsFlag: false,
          dashboardsFlagByProject: { [PERSONAL.id]: false, [SHOP.id]: true },
        });

        expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
          "Pinned dashboards in Shop",
        );
      });
    });

    describe("when the page's organization has not arrived", () => {
      /** @scenario "In Gateway or Coding agents, the Dashboards section follows the named project's release flag" */
      it("draws no section until the release flag can be asked", async () => {
        renderSidebar({
          ...codingAgents,
          organization: null,
          dashboardsFlagByProject: { [SHOP.id]: true },
        });

        await expectNoStarredSection();
      });
    });

    describe("when this browser turned Dashboards on but Shop is not released", () => {
      /** @scenario "This browser's Dashboards override decides the named project's section" */
      it("hands the section Shop", async () => {
        applyFeatureFlagOverridesFromSearch("?ff_release_dashboards=on");
        renderSidebar({ ...codingAgents, dashboardsFlagByProject: { [SHOP.id]: false } });

        expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
          "Pinned dashboards in Shop",
        );
      });
    });

    describe("when this browser turned Dashboards off but Shop is released", () => {
      /** @scenario "This browser's Dashboards override decides the named project's section" */
      it("draws no section", async () => {
        applyFeatureFlagOverridesFromSearch("?ff_release_dashboards=off");
        renderSidebar({ ...codingAgents, dashboardsFlagByProject: { [SHOP.id]: true } });

        await expectNoStarredSection();
      });
    });

    describe("when the member may view dashboards in the workspace but not in Shop", () => {
      /** @scenario "In Gateway or Coding agents, the Dashboards section follows the named project's view grant" */
      it("draws no section, so no '+' offers Dashboards Shop will not open", async () => {
        renderSidebar({
          ...codingAgents,
          permissions: ["analytics:view"],
          permissionsByProject: { [PERSONAL.id]: ["analytics:view"], [SHOP.id]: [] },
        });

        await expectNoStarredSection();
      });
    });

    describe("when the member may view dashboards in Shop but not in the workspace", () => {
      /** @scenario "In Gateway or Coding agents, the Dashboards section follows the named project's view grant" */
      it("hands the section Shop", async () => {
        renderSidebar({
          ...codingAgents,
          permissions: [],
          permissionsByProject: { [SHOP.id]: ["analytics:view"] },
        });

        expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
          "Pinned dashboards in Shop",
        );
      });
    });
  });

  describe("given the same member, in LLM Ops", () => {
    /** @scenario "The LLM Ops sidebar's Dashboards section names no project" */
    it("hands the section no project, so it works in the one in scope", async () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(await screen.findByTestId("starred-dashboards")).toHaveTextContent(
        /^Pinned dashboards$/,
      );
    });
  });
});

/** The pinned section loads asynchronously, so its absence is only proven after a wait. */
async function expectNoStarredSection() {
  await expect(screen.findByTestId("starred-dashboards", {}, { timeout: 300 })).rejects.toThrow(
    "Unable to find an element",
  );
}

describe("Insights and Dashboards at the top of each product", () => {
  /** The labels of the sidebar's links, in order, up to and including the first named one. */
  const topLinks = (count: number) =>
    screen
      .getAllByRole("link")
      .slice(0, count)
      .map((link) => link.textContent?.trim());

  describe("given the library is on, release_insights is on and the member holds analytics:view", () => {
    /** @scenario "Insights sits under the first page of every product, and Dashboards heads its list" */
    it.each([
      { surface: "llm-ops" as const, pathname: "/demo", first: "Home" },
      { surface: "governance" as const, pathname: "/governance", first: "Home" },
      {
        surface: "me" as const,
        pathname: "/coding-agents",
        first: "My Usage",
        openableTeams: [{ ...PERSONAL_TEAM, ownerUserId: "user-1" }, SHOP_TEAM],
      },
    ])(
      "puts Insights after $first in $surface, and opens Dashboards from its list's heading",
      async ({ surface, pathname, first, openableTeams }) => {
        organizationLibrary.open = true;
        renderSidebar({
          surface,
          pathname,
          insightsFlag: true,
          ...(openableTeams ? { openableTeams, currentUserId: "user-1" } : {}),
        });

        expect(topLinks(2)).toEqual([first, "Insights"]);
        const list = await screen.findByTestId("product-dashboards");
        const opensDashboards = screen.getByRole("link", { name: "Dashboards" });
        expect(list).toContainElement(opensDashboards);
        expect(opensDashboards).toHaveAttribute("href", "/dashboards");
      },
    );

    /** @scenario "The Dashboards area lists Insights first" */
    it("leads the Dashboards area with Insights", () => {
      organizationLibrary.open = true;
      renderSidebar({ surface: "dashboards", pathname: "/dashboards", insightsFlag: true });

      expect(topLinks(2)).toEqual(["Insights", "All dashboards"]);
    });
  });
});
