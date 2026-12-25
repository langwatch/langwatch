/**
 * @vitest-environment jsdom
 * A product sidebar's Dashboards section with the organization's area on, over the real tRPC
 * hooks and a transport the test answers.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { openDraftAddress } from "../behavior/use-draft-board.ts";
import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { SidebarStarsSection } from "../ui/sections/sidebar-stars-section.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
/** The project the stub host has in view. */
const IN_VIEW = { id: "proj-1", slug: "test-project", name: "Test Project" };

const board = ({
  id,
  homeProduct = "gateway",
  scope = "ORGANIZATION",
  project = SHOP,
}: {
  id: string;
  homeProduct?: string;
  scope?: string;
  project?: typeof SHOP;
}) => ({
  id,
  name: id,
  description: null,
  createdById: "someone",
  ownerName: null,
  scope,
  homeProduct,
  updatedAt: new Date("2026-11-01"),
  project,
  openProject: project,
});

function render({
  element,
  listed,
  host = new StubAnalyticsHost(),
  storeProjects = [SHOP],
  sidebarOrder = [],
  scopeGraph = [],
}: {
  element: ReactElement;
  listed: unknown[];
  host?: StubAnalyticsHost;
  storeProjects?: readonly (typeof SHOP)[];
  sidebarOrder?: readonly string[] | Error;
  /** The organization's teams, or what each read of them answers. */
  scopeGraph?: unknown[] | (() => Promise<unknown>);
}) {
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    if (call.path === "boards.listInOrganization") return Promise.resolve(listed);
    if (call.path === "boards.listStarred") return Promise.resolve([]);
    if (call.path === "boards.storeProjects") return Promise.resolve(storeProjects);
    if (call.path === "boards.update") return Promise.resolve({});
    if (call.path === "boards.getAll") return Promise.resolve([]);
    if (call.path === "organization.getScopeGraph") {
      return typeof scopeGraph === "function" ? scopeGraph() : Promise.resolve(scopeGraph);
    }
    if (call.path === "boards.sidebarOrder") {
      return sidebarOrder instanceof Error
        ? Promise.reject(sidebarOrder)
        : Promise.resolve({ dashboardIds: sidebarOrder });
    }
    if (call.path === "boards.reorderSidebar") return Promise.resolve({ success: true });
    if (call.path === "boards.sidebarPlacements") {
      return Promise.resolve({ sidebars: [] });
    }
    if (call.path === "boards.create" || call.path === "boards.createAtScope") {
      // Stored, so every read after it lists the board.
      const input = call.input as {
        projectId: string;
        name: string;
        scope?: string;
        homeProduct: string;
      };
      const project = storeProjects.find(({ id }) => id === input.projectId) ?? SHOP;
      const made = {
        ...board({ id: "board-new", homeProduct: input.homeProduct, project }),
        scope: input.scope ?? "PROJECT",
        name: input.name,
      };
      listed.push(made);
      return Promise.resolve(made);
    }
    return NO_PROCEDURES(call);
  };
  renderDashboards({ element, host, answer });
  return { host, calls, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** Every area's "+" is a menu; its New dashboard opens the dialog. */
async function openNewDashboard(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Add a dashboard" }));
  await user.click(await screen.findByRole("menuitem", { name: /New dashboard/ }));
}

/** Presses the dialog's Create once it is offered: Coding agents finds my project first. */
async function pressCreate(user: ReturnType<typeof userEvent.setup>) {
  const create = await screen.findByRole("button", { name: "Create" });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
}

/** My own personal project, and the teams' read that names it. */
const PERSONAL = {
  id: "proj-personal",
  slug: "personal-ada-abc123",
  name: "Personal Workspace",
};
const WITH_PERSONAL = [
  { id: "org-1", teams: [{ isPersonal: true, personalOf: "user-1", projects: [PERSONAL] }] },
];
const MAY_SHARE = ["analytics:create", "analytics:update"];

const inputsTo = (calls: UiProcedureCall[], path: string) =>
  calls.filter((call) => call.path === path).map((call) => call.input);

const linkNames = (list: HTMLElement) =>
  within(list)
    .queryAllByRole("link")
    .map((link) => link.textContent);

describe("a product's Dashboards section", () => {
  describe("given more of the product's boards than the section shows", () => {
    /**
     * @scenario "Each product's sidebar lists its own boards"
     * @scenario "A sidebar lists five dashboards, then all of them"
     */
    it("lists five by name, then Show all and Show less, and none from other products", async () => {
      const gateway = Array.from({ length: 14 }, (_, index) =>
        board({ id: `Board ${String(index).padStart(2, "0")}` }),
      );
      const { user } = render({
        element: <ProductDashboardsSection product="gateway" />,
        listed: [...gateway, board({ id: "Elsewhere", homeProduct: "llm-ops" })],
      });

      const list = await screen.findByRole("list", { name: "Dashboards" });
      expect(linkNames(list)).toHaveLength(5);
      expect(within(list).queryByRole("link", { name: /^Elsewhere/ })).toBeNull();

      await user.click(screen.getByRole("button", { name: "Show all 14" }));
      expect(linkNames(list)).toHaveLength(14);
      await user.click(screen.getByRole("button", { name: "Show less" }));
      expect(linkNames(list)).toHaveLength(5);
    });
  });

  describe("given dashboards of a project, of no product and of a project I can't read", () => {
    /** @scenario "A sidebar says where a dashboard belongs and who can see it" */
    it.each([
      {
        sidebar: "LLM Ops",
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: board({ id: "ours", scope: "PROJECT", homeProduct: "llm-ops", project: IN_VIEW }),
        says: "ours, Shared with Test Project",
        opens: "/test-project/dashboards/ours",
      },
      {
        sidebar: "Dashboards",
        element: <SidebarStarsSection />,
        listed: { ...board({ id: "week" }), homeProduct: null },
        says: "week, Shared with the organization",
        opens: "/dashboards/week",
      },
      {
        sidebar: "Gateway",
        element: <ProductDashboardsSection product="gateway" />,
        listed: { ...board({ id: "spend" }), project: null },
        says: "spend, Shared with the organization",
        opens: "/gateway/dashboards/spend",
      },
    ])("says who sees it and opens it in $sidebar", async ({ element, listed, says, opens }) => {
      render({ element, listed: [listed] });

      const list = await screen.findByRole("list", { name: "Dashboards" });
      const [row, ...others] = within(list).getAllByRole("link");
      expect(row).toHaveAccessibleName(says);
      expect(row).toHaveAttribute("href", opens);
      expect(others).toEqual([]);
    });
  });

  describe("given an Only me, a Project and an Organization dashboard", () => {
    /** @scenario "A sidebar row's icon says who can see the dashboard" */
    it("draws a lock, a dashboard and a building, each in words in the link's name", async () => {
      const here = { homeProduct: "llm-ops", project: IN_VIEW };
      render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [
          board({ id: "Mine", scope: "PRIVATE", ...here }),
          board({ id: "Ours", scope: "PROJECT", ...here }),
          board({ id: "Everyone's", ...here }),
        ],
      });
      const list = await screen.findByRole("list", { name: "Dashboards" });
      const iconOf = (name: string) =>
        within(list).getByRole("link", { name }).querySelector("[data-row-icon]");

      const mine = iconOf("Mine, Only you can see this");
      const ours = iconOf("Ours, Shared with Test Project");
      const everyones = iconOf("Everyone's, Shared with the organization");
      expect(mine?.querySelector(".lucide-lock")).not.toBeNull();
      expect(ours?.querySelector(".lucide-layout-dashboard")).not.toBeNull();
      expect(everyones?.querySelector("[class*=lucide-building]")).not.toBeNull();
    });

    /** @scenario "Who can see a dashboard is said in its sidebar link, with no mouse needed" */
    it("says it in a tooltip once the keyboard reaches the link", async () => {
      const { user } = render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [board({ id: "Mine", scope: "PRIVATE", homeProduct: "llm-ops" })],
      });
      const link = await screen.findByRole("link", { name: "Mine, Only you can see this" });
      expect(screen.queryByRole("tooltip")).toBeNull();

      await user.tab();
      act(() => link.focus());

      expect(await screen.findByRole("tooltip")).toHaveTextContent("Only you can see this");
    });
  });

  describe("given a project in view where the member may not create", () => {
    /** @scenario "A dashboard made in a project belongs to that project" */
    it("offers no New dashboard, though another project would take one", async () => {
      const { calls, user } = render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [SHOP.id]: ["analytics:create", "analytics:update"] },
        }),
        storeProjects: [SHOP],
      });

      await waitFor(() => expect(calls.map((call) => call.path)).toContain("boards.storeProjects"));
      await user.click(await screen.findByRole("button", { name: "Add a dashboard" }));
      expect(await screen.findByRole("menuitem", { name: /Add existing/ })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: /New dashboard/ })).toBeNull();
    });
  });

  describe("given the member's sidebar order cannot be read", () => {
    /** @scenario "Reordering in one project keeps the place of boards listed only in another" */
    it("lists the boards by name and offers no reorder, so a save cannot drop stored slots", async () => {
      render({
        element: <ProductDashboardsSection product="gateway" />,
        listed: [board({ id: "Beta" }), board({ id: "Alpha" })],
        sidebarOrder: new UiProcedureRefusal("forbidden", 403),
      });

      const list = await screen.findByRole("list", { name: "Dashboards" });
      expect(linkNames(list)).toEqual(["Alpha", "Beta"]);
      expect(screen.queryByRole("button", { name: /^Reorder / })).toBeNull();
    });
  });

  describe("given LLM Ops boards at every scope, with a project in view", () => {
    /** @scenario "The LLM Ops section in a project lists the same boards, filtered" */
    it("lists each in the section by name, stars read nowhere, and no other project's", async () => {
      render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [
          board({ id: "Organization board", homeProduct: "llm-ops" }),
          board({ id: "Only me board", homeProduct: "llm-ops", scope: "PRIVATE" }),
          board({
            id: "Project board",
            homeProduct: "llm-ops",
            scope: "PROJECT",
            project: IN_VIEW,
          }),
          board({ id: "Shop's Project board", homeProduct: "llm-ops", scope: "PROJECT" }),
        ],
      });

      const list = await screen.findByRole("list", { name: "Dashboards" });
      expect(linkNames(list)).toEqual(["Only me board", "Organization board", "Project board"]);
      expect(screen.queryByRole("list", { name: "Starred" })).toBeNull();
    });
  });

  describe("given my own My dashboard in the project in view and another in Shop", () => {
    const myDashboard = ({ id, project }: { id: string; project: typeof SHOP }) => ({
      ...board({ id, homeProduct: "llm-ops", scope: "PRIVATE", project }),
      name: "My dashboard",
      createdById: "user-1",
    });

    /** @scenario "The sidebar lists only my My dashboard for the project I am in" */
    it("lists mine of the project in view alone, and another member's My dashboard as before", async () => {
      render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [
          myDashboard({ id: "mine-in-shop", project: SHOP }),
          myDashboard({ id: "mine-here", project: IN_VIEW }),
          { ...board({ id: "theirs", homeProduct: "llm-ops" }), name: "My dashboard" },
        ],
      });

      const list = await screen.findByRole("list", { name: "Dashboards" });
      const hrefs = within(list)
        .getAllByRole("link", { name: /^My dashboard/ })
        .map((link) => link.getAttribute("href"));
      // LLM Ops rows open at the project in view's address, which draws LLM Ops (R4).
      expect(hrefs).toEqual([
        `/${IN_VIEW.slug}/dashboards/mine-here`,
        `/${IN_VIEW.slug}/dashboards/theirs`,
      ]);
    });
  });

  describe("given the board I have open is listed", () => {
    // The params each board route captures, as the route table declares them.
    describe.each([
      { address: "/dashboards/Checkout", params: { dashboardId: "Checkout" } },
      {
        address: "/shop-abc123/dashboards/Checkout",
        params: { project: SHOP.slug, dashboardId: "Checkout" },
      },
    ])("when it is open at $address", ({ params }) => {
      /** @scenario "The open board's sidebar row is marked as the page I am on" */
      it("marks its row, and no other, as the current page", async () => {
        render({
          element: <ProductDashboardsSection product="gateway" />,
          listed: [board({ id: "Checkout" }), board({ id: "Refunds" })],
          host: new StubAnalyticsHost({ route: { params, query: {} } }),
        });

        const list = await screen.findByRole("list", { name: "Dashboards" });
        expect(within(list).getByRole("link", { name: /^Checkout/ })).toHaveAttribute(
          "aria-current",
          "page",
        );
        expect(within(list).getByRole("link", { name: /^Refunds/ })).not.toHaveAttribute(
          "aria-current",
        );
      });
    });
  });

  describe("given LLM Ops with no saved board", () => {
    /** @scenario "From LangWatch boards are not listed for now" */
    it("says No dashboards yet and lists no From LangWatch group", async () => {
      render({ element: <ProductDashboardsSection product="llm-ops" />, listed: [] });

      const section = await screen.findByRole("region", { name: "Dashboards" });
      expect(within(section).getByText("No dashboards yet")).toBeInTheDocument();
      expect(within(section).queryByText("From LangWatch")).toBeNull();
      expect(screen.queryByRole("list", { name: "From LangWatch" })).toBeNull();
    });
  });

  describe("given any product in a project", () => {
    /** @scenario "The Dashboards section has no templates entry" */
    it.each(["llm-ops", "gateway"] as const)("has no Browse templates in %s", async (product) => {
      render({ element: <ProductDashboardsSection product={product} />, listed: [] });

      await screen.findByRole("region", { name: "Dashboards" });
      expect(screen.queryByText("Browse templates")).toBeNull();
    });
  });

  describe("given no board homed in the product", () => {
    /** @scenario "Each product's sidebar lists its own boards" */
    it('still draws the heading, its "+" and the quiet line, and no other product\'s', async () => {
      render({
        element: <ProductDashboardsSection product="gateway" />,
        listed: [board({ id: "Elsewhere", homeProduct: "llm-ops" })],
        host: new StubAnalyticsHost({ projectPermissions: { [SHOP.id]: ["analytics:update"] } }),
      });

      const section = await screen.findByRole("region", { name: "Dashboards" });
      expect(within(section).getByText("No dashboards yet")).toBeInTheDocument();
      expect(within(section).getByText("Dashboards")).toBeInTheDocument();
      expect(within(section).getByRole("button", { name: "Add a dashboard" })).toBeVisible();
      expect(within(section).queryByRole("link", { name: /^Elsewhere/ })).toBeNull();
    });
  });

  describe("given a store project where the member may create but not update", () => {
    /** @scenario "Each product's sidebar lists its own boards" */
    it("offers New dashboard in LLM Ops, where a board can be Project, and only Add existing in Gateway", async () => {
      const { user } = render({
        element: (
          <>
            <ProductDashboardsSection product="llm-ops" />
            <ProductDashboardsSection product="gateway" />
          </>
        ),
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [IN_VIEW.id]: ["analytics:create"] },
        }),
        storeProjects: [IN_VIEW],
      });

      // Both sections read the same store project, so once LLM Ops offers it, Gateway has decided.
      const [llmOps, gateway] = await screen.findAllByRole("region", { name: "Dashboards" });
      if (!llmOps || !gateway) throw new Error("expected two Dashboards sections");
      await user.click(await within(llmOps).findByRole("button", { name: "Add a dashboard" }));
      expect(await screen.findByRole("menuitem", { name: /New dashboard/ })).toBeVisible();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await user.click(within(gateway).getByRole("button", { name: "Add a dashboard" }));
      expect(await screen.findByRole("menuitem", { name: /Add existing/ })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: /New dashboard/ })).toBeNull();
    });
  });

  describe("given no project where the member may create", () => {
    /** @scenario "Nobody without analytics:create anywhere is offered creation" */
    it("offers no New dashboard in any product's section", async () => {
      const { calls } = render({
        element: (
          <>
            <ProductDashboardsSection product="me" />
            <ProductDashboardsSection product="llm-ops" />
            <ProductDashboardsSection product="gateway" />
            <ProductDashboardsSection product="governance" />
          </>
        ),
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [SHOP.id]: ["analytics:view", "analytics:update"] },
        }),
        storeProjects: [],
      });

      await waitFor(() => expect(screen.getAllByText("No dashboards yet")).toHaveLength(4));
      // Absence only counts once the store projects are answered.
      await waitFor(() => expect(calls.map((call) => call.path)).toContain("boards.storeProjects"));
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
    });
  });

  describe("given a board of a project where the member may edit and delete", () => {
    const editor = () =>
      new StubAnalyticsHost({
        projectPermissions: { [SHOP.id]: ["analytics:update", "analytics:delete"] },
      });

    describe("when they open its row's menu", () => {
      /** @scenario "A sidebar row's menu follows the library row's rules" */
      it("offers the library's Rename, Duplicate, Remove from Gateway and Delete", async () => {
        const { host, user } = render({
          element: <ProductDashboardsSection product="gateway" />,
          listed: [board({ id: "Checkout" })],
          host: editor(),
        });

        await user.click(await screen.findByRole("button", { name: "Actions for Checkout" }));

        const items = await screen.findAllByRole("menuitem");
        expect(items.map((item) => item.textContent)).toEqual([
          "Rename",
          "Duplicate",
          "Remove from Gateway",
          "Delete",
        ]);
        expect(host.navigations).toEqual([]);
      });
    });

    describe("when they rename it from the menu", () => {
      /** @scenario "A sidebar row's menu follows the library row's rules" */
      it("edits the name in place and saves it in the owning project on Enter", async () => {
        const { calls, user } = render({
          element: <ProductDashboardsSection product="gateway" />,
          listed: [board({ id: "Checkout" })],
          host: editor(),
        });

        await user.click(await screen.findByRole("button", { name: "Actions for Checkout" }));
        await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
        const field = await screen.findByRole("textbox", { name: "Dashboard name" });
        await user.clear(field);
        await user.type(field, "Refunds{Enter}");

        await waitFor(() =>
          expect(inputsTo(calls, "boards.update")).toEqual([
            { projectId: SHOP.id, dashboardId: "Checkout", name: "Refunds" },
          ]),
        );
      });
    });
  });

  describe("given a board of a project where the member may only view", () => {
    /** @scenario "A sidebar row's menu follows the library row's rules" */
    it("offers no Rename and no Delete", async () => {
      const { user } = render({
        element: <ProductDashboardsSection product="gateway" />,
        listed: [board({ id: "Checkout" })],
      });

      await user.click(await screen.findByRole("button", { name: "Actions for Checkout" }));

      expect(await screen.findByRole("menuitem", { name: /Remove from Gateway/ })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    });
  });

  describe("given a new board open and not stored yet", () => {
    // The board screen does this on arriving at the draft's address. This file shares modules
    // with others in its worker, so a draft another file stored would otherwise hide the row.
    beforeEach(() => openDraftAddress("proj-1"));

    /** @scenario "AC162h The product sidebar lists the new board while it is open" */
    it("lists it first by its untitled name as the page in view, with no empty note", async () => {
      render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed: [],
        host: new StubAnalyticsHost({ route: { params: { dashboardId: "new" }, query: {} } }),
      });

      const list = await screen.findByRole("list", { name: "New dashboard" });
      const row = await within(list).findByRole("link", { name: /Untitled dashboard/ });
      expect(row).toHaveAttribute("aria-current", "page");
      expect(screen.queryByText("No dashboards yet")).toBeNull();
    });

    describe("when the member opens its row's menu", () => {
      const openDraft = () =>
        render({
          element: <ProductDashboardsSection product="llm-ops" />,
          listed: [],
          host: new StubAnalyticsHost({ route: { params: { dashboardId: "new" }, query: {} } }),
        });

      /** @scenario "AC162k The new board's sidebar row has its menu before it is stored" */
      it("offers Rename and Delete", async () => {
        const { user } = openDraft();

        await user.click(
          await screen.findByRole("button", { name: /^Actions for Untitled dashboard/ }),
        );

        const items = await screen.findAllByRole("menuitem");
        expect(items.map((item) => item.textContent)).toEqual(["Rename", "Delete"]);
      });

      /** @scenario "AC162k The new board's sidebar row has its menu before it is stored" */
      it("throws the board away on Delete, storing nothing, and leaves for the dashboards", async () => {
        const { host, calls, user } = openDraft();

        await user.click(
          await screen.findByRole("button", { name: /^Actions for Untitled dashboard/ }),
        );
        await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

        expect(host.navigations).toEqual(["/test-project/dashboards"]);
        expect(calls.filter(({ path }) => path.startsWith("boards.create"))).toEqual([]);
      });
    });
  });

  describe("given LLM Ops in the project in view, which is the store project", () => {
    /**
     * @scenario "AC162i A product sidebar's '+' in a project opens the new board in that project"
     * @scenario "Create in the New dashboard dialog stores the board at once"
     * @scenario "A dashboard made in a project belongs to that project"
     */
    it("stores it at once, opens it at the project's address and lists it as the page in view", async () => {
      const host = new StubAnalyticsHost({
        projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      });
      const listed: unknown[] = [];
      const { calls, user } = render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed,
        host,
        storeProjects: [IN_VIEW],
      });

      await openNewDashboard(user);
      const name = await screen.findByRole("textbox", { name: "Name" });
      await user.clear(name);
      await user.type(name, "Support costs");
      await user.click(screen.getByRole("button", { name: "Create" }));

      await waitFor(() =>
        expect(host.navigations).toEqual([`/${IN_VIEW.slug}/dashboards/board-new`]),
      );
      expect(inputsTo(calls, "boards.create")).toEqual([
        { projectId: IN_VIEW.id, name: "Support costs", homeProduct: "llm-ops" },
      ]);
      // The sidebar as the app draws it at the stored board's address.
      cleanup();
      render({
        element: <ProductDashboardsSection product="llm-ops" />,
        listed,
        host: new StubAnalyticsHost({
          route: { params: { project: IN_VIEW.slug, dashboardId: "board-new" }, query: {} },
        }),
        storeProjects: [IN_VIEW],
      });
      const list = await screen.findByRole("list", { name: "Dashboards" });
      const row = within(list).getByRole("link", { name: /^Support costs/ });
      expect(row).toHaveAttribute("aria-current", "page");
      expect(screen.queryByRole("list", { name: "New dashboard" })).toBeNull();
    });
  });

  describe("given Coding agents with my personal project in view, which is the store project", () => {
    /** @scenario 'A board made from the Coding agents "+" opens in Coding agents' */
    it("stores it in my personal project and opens it at the Coding agents address", async () => {
      const host = new StubAnalyticsHost({
        project: { ...PERSONAL, hasFirstMessage: true, isPersonal: true },
        projectPermissions: { [PERSONAL.id]: ["analytics:create", "analytics:update"] },
      });
      const listed: unknown[] = [];
      const { calls, user } = render({
        element: <ProductDashboardsSection product="me" />,
        listed,
        host,
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph: WITH_PERSONAL,
      });

      await openNewDashboard(user);
      await pressCreate(user);

      await waitFor(() =>
        expect(host.navigations).toEqual(["/coding-agents/dashboards/board-new"]),
      );
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: PERSONAL.id,
          name: "Untitled dashboard 1",
          scope: "PRIVATE",
          homeProduct: "me",
        },
      ]);
      cleanup();
      render({
        element: <ProductDashboardsSection product="me" />,
        listed,
        host: new StubAnalyticsHost({
          project: { ...PERSONAL, hasFirstMessage: true, isPersonal: true },
          route: { params: { dashboardId: "board-new" }, query: {} },
        }),
        storeProjects: [IN_VIEW, PERSONAL],
      });
      const list = await screen.findByRole("list", { name: "Dashboards" });
      expect(within(list).getByRole("link", { name: /^Untitled dashboard 1/ })).toHaveAttribute(
        "aria-current",
        "page",
      );
    });
  });

  describe("given Coding agents with another project in view", () => {
    /** @scenario "A dashboard made in Coding agents, Gateway or Governance belongs to that product" */
    it("stores it in my own personal project all the same", async () => {
      const { calls, user } = render({
        element: <ProductDashboardsSection product="me" />,
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [IN_VIEW.id]: MAY_SHARE, [PERSONAL.id]: MAY_SHARE },
        }),
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph: WITH_PERSONAL,
      });

      await openNewDashboard(user);
      await pressCreate(user);

      await waitFor(() =>
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          expect.objectContaining({ projectId: PERSONAL.id, scope: "PRIVATE", homeProduct: "me" }),
        ]),
      );
    });

    /** @scenario "Coding agents waits for my personal project before it creates" */
    it("offers what I may do in my personal project, not in the one in view", async () => {
      const { user } = render({
        element: <ProductDashboardsSection product="me" />,
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [IN_VIEW.id]: ["analytics:create"], [PERSONAL.id]: MAY_SHARE },
        }),
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph: WITH_PERSONAL,
      });

      await openNewDashboard(user);

      expect(await screen.findByRole("radio", { name: /Only me/ })).toBeChecked();
      expect(screen.getByRole("radio", { name: /Organization/ })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Create" })).toBeEnabled();
    });
  });

  describe("given Coding agents and a personal project not known yet", () => {
    /** Coding agents with the project in view and my own to store in, whose teams answer so. */
    const renderMine = (scopeGraph: () => Promise<unknown>) =>
      render({
        element: <ProductDashboardsSection product="me" />,
        listed: [],
        host: new StubAnalyticsHost({
          projectPermissions: { [IN_VIEW.id]: MAY_SHARE, [PERSONAL.id]: MAY_SHARE },
        }),
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph,
      });
    const create = () => screen.getByRole("button", { name: "Create" });

    /** @scenario "Coding agents waits for my personal project before it creates" */
    it("holds Create while it is being found, then stores in it", async () => {
      let answer: () => void = () => void 0;
      const found = new Promise<unknown>((resolve) => {
        answer = () => resolve(WITH_PERSONAL);
      });
      const { calls, user } = renderMine(() => found);
      await openNewDashboard(user);

      expect(await screen.findByText("Finding your personal project…")).toBeVisible();
      expect(create()).toBeDisabled();
      expect(screen.queryByRole("radio")).toBeNull();
      await user.type(screen.getByRole("textbox", { name: "Name" }), "{Enter}");
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([]);

      answer();
      await pressCreate(user);
      await waitFor(() =>
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          expect.objectContaining({ projectId: PERSONAL.id }),
        ]),
      );
    });

    /** @scenario "Coding agents waits for my personal project before it creates" */
    it("says it could not be loaded, and Retry finds it", async () => {
      const refusals = [new UiProcedureRefusal("forbidden", 403)];
      const { calls, user } = renderMine(() => {
        const refusal = refusals.pop();
        return refusal ? Promise.reject(refusal) : Promise.resolve(WITH_PERSONAL);
      });
      await openNewDashboard(user);

      expect(await screen.findByText("Couldn't load your personal project")).toBeVisible();
      expect(create()).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Retry" }));

      await pressCreate(user);
      await waitFor(() =>
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          expect.objectContaining({ projectId: PERSONAL.id }),
        ]),
      );
    });

    /** @scenario "Coding agents waits for my personal project before it creates" */
    it("says I have none, and never keeps it in the project in view", async () => {
      const { user } = renderMine(() => Promise.resolve([]));
      await openNewDashboard(user);

      expect(await screen.findByText("You have no personal project to keep this in")).toBeVisible();
      expect(create()).toBeDisabled();
    });
  });

  describe("given Coding agents in a project that is not my personal one", () => {
    /** @scenario 'A board made from the Coding agents "+" opens in Coding agents' */
    it("stores it at once and opens it at the Coding agents address", async () => {
      const host = new StubAnalyticsHost({
        projectPermissions: { [IN_VIEW.id]: MAY_SHARE, [PERSONAL.id]: MAY_SHARE },
      });
      const listed: unknown[] = [];
      const { calls, user } = render({
        element: <ProductDashboardsSection product="me" />,
        listed,
        host,
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph: WITH_PERSONAL,
      });

      await openNewDashboard(user);
      await pressCreate(user);

      await waitFor(() =>
        expect(host.navigations).toEqual(["/coding-agents/dashboards/board-new"]),
      );
      expect(inputsTo(calls, "boards.createAtScope")).toHaveLength(1);
      // The Coding agents sidebar as the app draws it at the new board's address.
      cleanup();
      render({
        element: <ProductDashboardsSection product="me" />,
        listed,
        host: new StubAnalyticsHost({ route: { params: { dashboardId: "board-new" }, query: {} } }),
        storeProjects: [IN_VIEW, PERSONAL],
        scopeGraph: WITH_PERSONAL,
      });
      const list = await screen.findByRole("list", { name: "Dashboards" });
      const row = within(list).getByRole("link", { name: /^Untitled dashboard 1/ });
      expect(row).toHaveAttribute("aria-current", "page");
      expect(row).toHaveAttribute("href", "/coding-agents/dashboards/board-new");
    });
  });

  describe("given Gateway, whose boards open in Gateway", () => {
    /** @scenario "Create in the New dashboard dialog stores the board at once" */
    it("stores it at once and opens it at the Gateway address", async () => {
      const host = new StubAnalyticsHost({
        projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      });
      const { user } = render({
        element: <ProductDashboardsSection product="gateway" />,
        listed: [],
        host,
        storeProjects: [IN_VIEW],
      });

      await openNewDashboard(user);
      await user.click(await screen.findByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.navigations).toEqual(["/gateway/dashboards/board-new"]));
    });
  });

  describe("given no new board open", () => {
    /** @scenario "AC162h The product sidebar lists the new board while it is open" */
    it("lists no new board row", async () => {
      render({ element: <ProductDashboardsSection product="llm-ops" />, listed: [] });

      expect(await screen.findByText("No dashboards yet")).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "New dashboard" })).toBeNull();
    });
  });
});
