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
import { afterEach, describe, expect, it, vi } from "vitest";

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

import { clearAllFeatureFlagOverrides } from "@langwatch/feature-flag-client";
import type {
  NavigationOrganization,
  NavigationProject,
  NavigationTeam,
} from "@langwatch/navigation-contract";
import { nowInstant, Temporal } from "@langwatch/time";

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

/** An organization creation date the given number of days before now, as the wire sends it. */
function createdDaysAgo(days: number): string {
  return Temporal.Instant.fromEpochMilliseconds(
    nowInstant().epochMilliseconds - days * 24 * 60 * 60 * 1000,
  ).toString();
}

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

/** Stands in for analytics' lent product Dashboards section, echoing its product. */
function LentProductDashboards({ product }: ProductDashboardsProps) {
  return <div data-testid="product-dashboards">Dashboards of {product}</div>;
}

/** Stands in for analytics' lent starred boards of the Dashboards sidebar. */
function LentSidebarStars() {
  return <div data-testid="sidebar-stars">Boards in your sidebar</div>;
}

const analyticsLends = uiDeclarations([
  {
    name: "analytics",
    installation: {
      capabilities: {},
      lends: [
        { token: ProductDashboardsToken, load: async () => ({ default: LentProductDashboards }) },
        { token: DashboardsSidebarStarsToken, load: async () => ({ default: LentSidebarStars }) },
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
        flags: {
          release_dashboards: { enabled: dashboardsFlag, isLoading: dashboardsLoading },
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

    /** @scenario "All dashboards has a star column that says what is in the Dashboards sidebar" */
    it("lists the member's starred boards right under All dashboards", async () => {
      organizationLibrary.open = true;
      renderSidebar({ surface: "dashboards", pathname: "/dashboards" });

      const allDashboards = screen.getByRole("link", { name: "All dashboards" });
      const stars = await screen.findByTestId("sidebar-stars");
      expect(allDashboards.compareDocumentPosition(stars)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  describe("given a board open at its Dashboards address", () => {
    /**
     * @scenario "A board opens in the chrome of the sidebar I opened it from"
     * @scenario 'A board opened at "/dashboards/<id>" draws the Dashboards chrome'
     */
    it("lists All dashboards and the starred boards, not a product's section", async () => {
      organizationLibrary.open = true;
      renderSidebar({ surface: "dashboards", pathname: "/dashboards/team-spend" });

      expect(screen.getByRole("link", { name: "All dashboards" })).not.toHaveAttribute(
        "aria-current",
      );
      expect(await screen.findByTestId("sidebar-stars")).toBeInTheDocument();
      expect(screen.queryByTestId("product-dashboards")).toBeNull();
    });
  });
});

describe("the LLM Ops sidebar", () => {
  describe("given the dashboards flag is on and the member holds analytics:view", () => {
    it("carries no Dashboards entry and no saved-dashboards list", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      expect(screen.getByRole("link", { name: "Analytics" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Dashboards" })).toBeNull();
      expect(screen.queryByTestId("saved-dashboards")).toBeNull();
    });
  });

  describe("given the Analytics entry", () => {
    /** @scenario "AC3b The Analytics entry opens Dashboards when the project can reach them" */
    it("opens Dashboards with no pill when Dashboards is reachable", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo" });

      const link = screen.getByRole("link", { name: "Analytics" });
      expect(link).toHaveAttribute("href", "/demo/dashboards");
      expect(within(link).queryByText("Legacy")).toBeNull();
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
      expect(seen()).toBe("/demo/dashboards");
    });

    /** @scenario "AC3q An aggregate project keeps the Analytics entry on analytics" */
    it("keeps an aggregate project on analytics even when Dashboards is reachable", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo/analytics", kind: "aggregate" });

      const link = screen.getByRole("link", { name: "Analytics" });
      expect(link).toHaveAttribute("href", "/demo/analytics");
      expect(link).toHaveAttribute("aria-current", "page");
    });

    /** @scenario "AC3m The Analytics entry is not marked active on a legacy analytics page when it leads to Dashboards" */
    it("is not marked active on a legacy analytics page when it leads to Dashboards", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo/analytics" });

      expect(screen.getByRole("link", { name: "Analytics" })).not.toHaveAttribute("aria-current");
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

  describe("given an organization younger than three weeks", () => {
    const young = { ...ORGANIZATION, createdAt: createdDaysAgo(2) };

    /** @scenario "An organization younger than three weeks has no Analytics entry in Observe" */
    it("offers no Analytics entry where it leads to Dashboards", () => {
      renderSidebar({ surface: "llm-ops", pathname: "/demo", organization: young });

      expect(screen.queryByRole("link", { name: "Analytics" })).toBeNull();
      expect(screen.getByRole("link", { name: "Trace Explorer" })).toBeInTheDocument();
    });

    /** @scenario "A young organization keeps the Analytics entry where it opens the old Analytics" */
    it("keeps the entry where it opens the old Analytics", () => {
      renderSidebar({
        surface: "llm-ops",
        pathname: "/demo",
        organization: young,
        dashboardsFlag: false,
      });

      expect(screen.getByRole("link", { name: "Analytics" })).toHaveAttribute(
        "href",
        "/demo/analytics",
      );
    });
  });

  describe("given an organization three weeks or older", () => {
    /** @scenario "An organization three weeks or older keeps the Analytics entry in Observe" */
    it("offers the Analytics entry, leading to Dashboards", () => {
      renderSidebar({
        surface: "llm-ops",
        pathname: "/demo",
        organization: { ...ORGANIZATION, createdAt: createdDaysAgo(30) },
      });

      expect(screen.getByRole("link", { name: "Analytics" })).toHaveAttribute(
        "href",
        "/demo/dashboards",
      );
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
      expect(screen.queryByTestId("sidebar-stars")).toBeNull();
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
