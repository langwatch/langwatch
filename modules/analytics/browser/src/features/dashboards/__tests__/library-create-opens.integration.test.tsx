/**
 * @vitest-environment jsdom
 * Create stores a library board starred at its scope and product, then opens it at its own
 * address, never "deleted or isn't shared"; a "/dashboards/new" draft stores on its first edit.
 * The dialog starts a new Langy chat; opening a stored board keeps the chat open.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { defineSlice } from "@langwatch/browser-host/global-store";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { LANGY_PAGE_CONTEXT_SLICE, type LangyPageContextState } from "@langwatch/langy-contract";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { startTransition, useEffect, useLayoutEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { LiveAddress } from "../../../model/analytics-address-written.ts";
import { AnalyticsHostProvider } from "../../../model/analytics-host.ts";
import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import { SUGGESTED_QUESTIONS } from "../langy/model/board-langy.ts";
import DashboardsLibraryScreen from "../ui/sections/dashboards-library.screen.tsx";
import OrganizationBoardScreen from "../ui/sections/organization-board.screen.tsx";
import { SidebarStarsSection } from "../ui/sections/sidebar-stars-section.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

// jsdom loads no stylesheet, so the theme colours the new widget's chart frame reads have no value.
vi.mock(import("@langwatch/design-system/color-mode"), async (importOriginal) => ({
  ...(await importOriginal()),
  getRawColorValue: () => "#123456",
}));

const IN_VIEW = { id: "proj-1", slug: "test-project", name: "Test Project" };
const UNAVAILABLE = "This dashboard was deleted or isn't shared with you.";
/** The project in view sits in a team's workspace; creation waits until the graph says so. */
const SCOPE_GRAPH = [{ teams: [{ isPersonal: false, projects: [{ id: IN_VIEW.id }] }] }];
const STARRED_LIST = "Starred dashboards";

/** The library's row for the board named `name`. */
async function libraryRowNamed(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole("table", { name: "Dashboards" });
  const found = (await within(table).findByText(name)).closest("tr");
  if (!found) throw new Error(`no library row for ${name}`);
  return found;
}

type Query = Readonly<Record<string, string | undefined>>;

/** A host whose address follows `navigate`, so the test moves from the library to the board. */
class NavigatingHost extends StubAnalyticsHost {
  dashboardId: string | undefined;
  query: Query = {};
  /** Each query write and whether it replaced the history entry rather than adding one. */
  readonly queryWrites: { query: Query; replace: boolean }[] = [];
  onNavigate: () => void = () => void 0;

  override route() {
    const params = this.dashboardId ? { dashboardId: this.dashboardId } : {};
    return { params, query: this.query };
  }

  override setQuery(next: Query, options?: { replace?: boolean }): void {
    this.query = next;
    this.queryWrites.push({ query: next, replace: options?.replace ?? false });
    this.onNavigate();
  }

  override navigate(to: string, options?: { replace?: boolean }): void {
    super.navigate(to, options);
    const [path = "", search = ""] = to.split("?");
    this.dashboardId = path.split("/").at(-1);
    this.query = Object.fromEntries(new URLSearchParams(search));
    this.onNavigate();
  }

  /** A link back to the library, as the Dashboards sidebar's "All dashboards" is. */
  backToLibrary(): void {
    this.dashboardId = void 0;
    this.query = {};
    this.onNavigate();
  }

  /** Back or Forward: the address moves without the host asking. */
  popTo(to: string): void {
    this.dashboardId = to.split("/").at(-1);
    this.query = {};
    this.onNavigate();
  }
}

/** Stands in for the sidebar: it holds the project's list from before the create. */
function HeldList() {
  analyticsApi.boards.getAll.useQuery({ projectId: IN_VIEW.id, includeOrganization: true });
  return null;
}

/**
 * A new host on every address change that, like the mount's, reads the address it was drawn at
 * and answers `addressNow` from the mount's shared `LiveAddress`. The double underneath records.
 */
function drawnAt(host: NavigatingHost, live: LiveAddress): NavigatingHost {
  const reading = host.route();
  return new Proxy(host, {
    get: (target, key) => {
      if (key === "route") return () => reading;
      if (key === "addressNow") return () => live.now(reading);
      if (key === "setQuery") {
        return (next: Query, options?: { replace?: boolean }) => {
          live.wrote({ from: reading, query: next });
          target.setQuery(next, options);
        };
      }
      if (key === "navigate") {
        return (to: string, options?: { replace?: boolean }) => {
          live.navigated();
          target.navigate(to, options);
        };
      }
      return Reflect.get(target, key);
    },
  });
}

/** Like the router, an address change is drawn in a transition. */
function Pages({ host }: { host: NavigatingHost }) {
  const [live] = useState(() => new LiveAddress());
  const [atAddress, setAtAddress] = useState(() => drawnAt(host, live));
  useEffect(() => {
    host.onNavigate = () => startTransition(() => setAtAddress(drawnAt(host, live)));
  }, [host, live]);
  useLayoutEffect(() => {
    live.drew(atAddress.route());
  }, [live, atAddress]);
  return (
    <AnalyticsHostProvider value={atAddress}>
      <HeldList />
      <SidebarStarsSection />
      {host.dashboardId ? <OrganizationBoardScreen /> : <DashboardsLibraryScreen />}
    </AnalyticsHostProvider>
  );
}

/** A board the test server holds, as a create stored it. */
type Made = {
  id: string;
  name: string;
  scope: string;
  homeProduct?: string;
  description?: string | null;
  isStarred?: boolean;
};

/** The server: the new board is in every read made after the create, and in none before. */
function server({
  calls,
  stored = Promise.resolve(),
  existing = [],
  refusals = 0,
}: {
  calls: UiProcedureCall[];
  /** Held until it settles, so the store is still waiting on the server. */
  stored?: Promise<void>;
  /** Boards stored before the test starts. */
  existing?: readonly Made[];
  /** How many creates the server refuses before it stores one. */
  refusals?: number;
}) {
  const made: Made[] = [...existing];
  const refused = { count: 0 };
  const listed = () =>
    made.map(({ id, name, scope, homeProduct = "llm-ops", description = null, isStarred }) => ({
      id,
      projectId: IN_VIEW.id,
      name,
      description,
      createdById: "user-1",
      scope,
      homeProduct,
      organizationId: scope === "ORGANIZATION" ? "org-1" : null,
      ownerProject: null,
      isStarred: isStarred === true,
      updatedAt: new Date("2026-11-01"),
    }));
  const libraryRows = () =>
    listed().map((board) => ({
      ...board,
      ownerName: null,
      project: IN_VIEW,
      openProject: IN_VIEW,
    }));
  const create = (input: {
    name?: string;
    scope?: string;
    homeProduct?: string;
    starred?: boolean;
  }) => {
    if (refused.count < refusals) {
      refused.count += 1;
      return Promise.reject(new UiProcedureRefusal("permission_denied", 403));
    }
    const board: Made = {
      id: "board-new",
      name: String(input.name),
      scope: input.scope ?? "PROJECT",
      homeProduct: input.homeProduct ?? "llm-ops",
      isStarred: input.starred === true,
    };
    made.push(board);
    return stored.then(() => listed().find(({ id }) => id === board.id));
  };
  return (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    const input = call.input as { name?: string; scope?: string; dashboardId?: string };
    switch (call.path) {
      case "boards.storeProjects":
        return Promise.resolve([IN_VIEW]);
      case "organization.getScopeGraph":
        return Promise.resolve(SCOPE_GRAPH);
      case "boards.listInOrganization":
        return Promise.resolve(libraryRows());
      case "boards.listStarred":
      case "dashboardWidgets.list":
        return Promise.resolve([]);
      case "boards.star":
        return Promise.resolve({ success: true });
      // The Dashboards sidebar's own order and the star order: none stored.
      case "boards.sidebarOrder":
        return Promise.resolve({ dashboardIds: [] });
      case "boards.sidebarPlacements":
        return Promise.resolve({ sidebars: [] });
      case "boards.getAll":
        return Promise.resolve(listed());
      case "boards.update": {
        const board = made.find(({ id }) => id === input.dashboardId);
        if (board && "description" in input) {
          board.description = (input as { description?: string | null }).description ?? null;
        }
        return Promise.resolve({ ...listed()[0], ...input });
      }
      case "boards.create":
      case "boards.createAtScope":
        return create(call.input as Parameters<typeof create>[0]);
      case "boards.resolve": {
        const board = made.find(({ id }) => id === input.dashboardId);
        return Promise.resolve({
          description: null,
          ...board,
          createdById: "user-1",
          updatedAt: new Date("2026-11-01"),
          project: IN_VIEW,
          openProject: IN_VIEW,
          ownerName: null,
        });
      }
      default:
        return NO_PROCEDURES(call);
    }
  };
}

/** A server answer the test lets go of. */
function heldAnswer() {
  let resolve: () => void = () => void 0;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const CREATE_MEMBER = {
  projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
};

/** Renders the library over `answer`, opens New dashboard, and returns the dialog's fields. */
async function openNewDashboard({
  host = new NavigatingHost(CREATE_MEMBER),
  answer,
}: {
  host?: NavigatingHost;
  answer: (call: UiProcedureCall) => Promise<unknown>;
}) {
  renderDashboards({ element: <Pages host={host} />, host, answer });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
  if (!newDashboard) throw new Error("no New dashboard button");
  await user.click(newDashboard);
  const dialog = within(await screen.findByRole("dialog"));
  return { host, user, dialog };
}

const createsOf = (calls: readonly UiProcedureCall[]) =>
  calls
    .filter(({ path }) => path.startsWith("boards.create"))
    .map(({ path, input }) => ({ path, input }));

describe("a board made in the library", () => {
  describe.each([
    { visibility: "Only me", scope: "PRIVATE" },
    { visibility: "Organization", scope: "ORGANIZATION" },
  ])("when it is made $visibility", ({ visibility, scope }) => {
    /**
     * @scenario "Create in the New dashboard dialog stores the board at once"
     * @scenario "A board made in the library is made at its scope in one write"
     */
    it("stores it in one call before it opens, at its stored address, never read as deleted", async () => {
      const seen = { unavailable: false };
      const watcher = new MutationObserver(() => {
        if (document.body.textContent?.includes(UNAVAILABLE)) seen.unavailable = true;
      });
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
      const calls: UiProcedureCall[] = [];
      const { host, user, dialog } = await openNewDashboard({ answer: server({ calls }) });

      await user.click(dialog.getByRole("radio", { name: new RegExp(visibility) }));
      await user.click(dialog.getByRole("button", { name: "Create" }));

      expect(await screen.findByRole("heading", { name: "Untitled dashboard 1" })).toBeVisible();
      watcher.disconnect();
      expect(createsOf(calls)).toEqual([
        {
          path: "boards.createAtScope",
          input: {
            projectId: IN_VIEW.id,
            name: "Untitled dashboard 1",
            scope,
            homeProduct: "llm-ops",
            starred: true,
          },
        },
      ]);
      expect(host.navigations).toEqual(["/dashboards/board-new"]);
      expect(host.replacements).toEqual([]);
      expect(seen.unavailable).toBe(false);
    });
  });

  /** @scenario "Create in the New dashboard dialog stores the board at once" */
  it("keeps the board, empty, when it is left with no edit, and the library lists it", async () => {
    const calls: UiProcedureCall[] = [];
    const { host, user, dialog } = await openNewDashboard({ answer: server({ calls }) });
    await user.clear(dialog.getByRole("textbox"));
    await user.type(dialog.getByRole("textbox"), "Weekly costs");
    await user.click(dialog.getByRole("button", { name: "Create" }));
    await screen.findByRole("heading", { name: "Weekly costs" });

    act(() => host.backToLibrary());

    expect(await libraryRowNamed("Weekly costs")).toBeVisible();
    expect(calls.filter(({ path }) => path === "boards.delete")).toEqual([]);
  });

  /**
   * @scenario "Create from the library with a name, product and who can see it"
   * @scenario "Create in the New dashboard dialog stores the board at once"
   */
  it("stores it homed in the product picked, under the name typed, at Create", async () => {
    const calls: UiProcedureCall[] = [];
    const { host, user, dialog } = await openNewDashboard({ answer: server({ calls }) });

    await user.selectOptions(dialog.getByRole("combobox", { name: "Product" }), "gateway");
    await user.clear(dialog.getByRole("textbox"));
    await user.type(dialog.getByRole("textbox"), "Gateway spend");
    await user.click(dialog.getByRole("button", { name: "Create" }));

    await screen.findByRole("heading", { name: "Gateway spend" });
    expect(createsOf(calls).map(({ input }) => input)).toEqual([
      {
        projectId: IN_VIEW.id,
        name: "Gateway spend",
        scope: "ORGANIZATION",
        homeProduct: "gateway",
        starred: true,
      },
    ]);
    expect(host.navigations).toEqual(["/dashboards/board-new"]);
  });

  describe("given nothing is starred", () => {
    /** @scenario "A board made in Dashboards is starred at once" */
    it("lists it starred in the Dashboards sidebar as the open page, and stars its library row", async () => {
      const calls: UiProcedureCall[] = [];
      const { host, user, dialog } = await openNewDashboard({ answer: server({ calls }) });
      expect(screen.queryByRole("list", { name: STARRED_LIST })).toBeNull();

      await user.selectOptions(dialog.getByRole("combobox", { name: "Product" }), "gateway");
      await user.clear(dialog.getByRole("textbox"));
      await user.type(dialog.getByRole("textbox"), "Weekly costs");
      await user.click(dialog.getByRole("button", { name: "Create" }));
      await screen.findByRole("heading", { name: "Weekly costs" });

      const starred = await screen.findByRole("list", { name: STARRED_LIST });
      const link = within(starred).getByRole("link", { name: "Weekly costs" });
      expect(link).toHaveAttribute("href", "/dashboards/board-new");
      expect(link).toHaveAttribute("aria-current", "page");
      // Starred by the create itself: no second write to star it.
      expect(calls.filter(({ path }) => path === "boards.star")).toEqual([]);
      expect(host.failures).toEqual([]);

      act(() => host.backToLibrary());
      const row = await libraryRowNamed("Weekly costs");
      expect(
        within(row).getByRole("button", { name: "Remove Weekly costs from the sidebar" }),
      ).toBeVisible();
    });
  });

  describe("when Create is pressed twice before the store is answered", () => {
    /** @scenario "Pressing Create twice makes one board" */
    it("stores and opens exactly one board", async () => {
      const answer = heldAnswer();
      const calls: UiProcedureCall[] = [];
      const { host, user, dialog } = await openNewDashboard({
        answer: server({ calls, stored: answer.promise }),
      });
      const create = dialog.getByRole("button", { name: "Create" });

      await user.dblClick(create);
      await user.type(dialog.getByRole("textbox"), "{Enter}");
      // Not opened until it is stored.
      expect(host.navigations).toEqual([]);
      expect(screen.getByRole("dialog")).toBeVisible();

      answer.resolve();

      await screen.findByRole("heading", { name: "Untitled dashboard 1" });
      expect(createsOf(calls)).toHaveLength(1);
      expect(host.navigations).toEqual(["/dashboards/board-new"]);
    });
  });

  describe("when the server refuses the store", () => {
    /** @scenario "A refused Create keeps the dialog open and makes nothing" */
    it("keeps the dialog open with what I entered, says why, and Create can be pressed again", async () => {
      const calls: UiProcedureCall[] = [];
      const host = new NavigatingHost(langyMember());
      const { user, dialog } = await openNewDashboard({
        host,
        answer: server({ calls, refusals: 1 }),
      });
      await user.clear(dialog.getByRole("textbox"));
      await user.type(dialog.getByRole("textbox"), "Weekly costs");
      await user.click(dialog.getByRole("radio", { name: /Organization/ }));

      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.fallbackTitle).toBe("Couldn't create the dashboard");
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(dialog.getByRole("textbox")).toHaveValue("Weekly costs");
      expect(dialog.getByRole("radio", { name: /Organization/ })).toBeChecked();
      await waitFor(() => expect(dialog.getByRole("button", { name: "Create" })).toBeEnabled());
      expect(host.navigations).toEqual([]);
      expect(host.langyChats).toEqual([]);
      expect(calls.filter(({ path }) => path === "boards.star")).toEqual([]);
      expect(screen.queryByRole("list", { name: STARRED_LIST })).toBeNull();
      expect(screen.queryByRole("row", { name: /Weekly costs/ })).toBeNull();

      await user.click(dialog.getByRole("button", { name: "Create" }));

      await screen.findByRole("heading", { name: "Weekly costs" });
      expect(host.navigations).toEqual(["/dashboards/board-new"]);
    });
  });

  /** @scenario "Building a widget myself on a new board from Dashboards keeps me in Dashboards" */
  /** @scenario "The widget editor stays open when the draft is stored" */
  it('keeps the page and the widget editor while "I\'ll build it myself" stores a draft opened by address', async () => {
    const host = new NavigatingHost({
      flags: { release_dashboards: true, release_langy_enabled: true },
      permissions: [...ANALYTICS_MEMBER_PERMISSIONS, "langy:create"],
      ...CREATE_MEMBER,
    });
    host.dashboardId = "new";
    const seen = { blank: false };
    renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls: [] }) });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await screen.findByRole("heading", { name: "Untitled dashboard 1" });
    const watcher = new MutationObserver(() => {
      if (!screen.queryByRole("heading", { name: "Untitled dashboard 1" })) seen.blank = true;
    });
    watcher.observe(document.body, { childList: true, subtree: true });

    await user.click(screen.getAllByRole("button", { name: /Add a widget/ })[0]!);
    await user.click(await screen.findByRole("button", { name: "I'll build it myself" }));

    await waitFor(() =>
      expect(host.replacements).toEqual(["/dashboards/board-new?editWidget=new"]),
    );
    await screen.findByRole("tab", { name: "API / MCP" });
    watcher.disconnect();
    expect(host.navigations).toEqual(["/dashboards/board-new?editWidget=new"]);
    expect(seen.blank).toBe(false);
    expect(screen.getByRole("tab", { name: "API / MCP" })).toBeInTheDocument();
  });

  describe("when the library is opened at ?new=1", () => {
    /** @scenario "The library opened to create a dashboard opens its create dialog" */
    it("opens the create dialog, drops the key in place, and creating opens the stored board", async () => {
      const host = new NavigatingHost(CREATE_MEMBER);
      host.query = { new: "1" };
      renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls: [] }) });
      const user = userEvent.setup({ pointerEventsCheck: 0 });

      await user.click(await screen.findByRole("radio", { name: /Organization/ }));
      expect(host.queryWrites).toEqual([{ query: {}, replace: true }]);
      await user.click(screen.getByRole("button", { name: "Create" }));

      const heading = await screen.findByRole("heading", { name: "Untitled dashboard 1" });
      expect(heading).toBeInTheDocument();
      expect(host.navigations).toEqual(["/dashboards/board-new"]);
    });
  });

  describe("when a draft opened at its address is still being stored", () => {
    /** Opens "/dashboards/new" and starts "I'll build it myself" on it. */
    async function startBuildingOnADraft(stored: Promise<void>) {
      const host = new NavigatingHost({
        flags: { release_dashboards: true, release_langy_enabled: true },
        permissions: [...ANALYTICS_MEMBER_PERMISSIONS, "langy:create"],
        ...CREATE_MEMBER,
      });
      host.dashboardId = "new";
      renderDashboards({
        element: <Pages host={host} />,
        host,
        answer: server({ calls: [], stored }),
      });
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await screen.findByRole("heading", { name: "Untitled dashboard 1" });
      await user.click(screen.getAllByRole("button", { name: /Add a widget/ })[0]!);
      await user.click(await screen.findByRole("button", { name: "I'll build it myself" }));
      await screen.findByRole("tab", { name: "API / MCP" });
      return host;
    }

    /** @scenario "The widget editor stays open when the draft is stored" */
    it("stores it with the editor's key once the server answers", async () => {
      const answer = heldAnswer();
      const host = await startBuildingOnADraft(answer.promise);

      answer.resolve();

      await waitFor(() =>
        expect(host.replacements).toEqual(["/dashboards/board-new?editWidget=new"]),
      );
    });

    /** @scenario "Back from a new board's draft leaves me where Back took me" */
    it("leaves the reader where Back took them when the server answers late", async () => {
      const answer = heldAnswer();
      const host = await startBuildingOnADraft(answer.promise);

      act(() => host.popTo("/dashboards/board_1"));
      await act(async () => {
        answer.resolve();
        await answer.promise;
      });
      await waitFor(() =>
        expect(screen.queryByRole("tab", { name: "API / MCP" })).not.toBeInTheDocument(),
      );

      expect(host.replacements).toEqual([]);
      expect(host.navigations).toEqual([]);
    });
  });
});

// Stands in for Langy, which owns the page context the open board hands its chip to.
const langyPageContext = defineSlice<LangyPageContextState>({
  name: LANGY_PAGE_CONTEXT_SLICE,
  create: (set) => ({
    pageContext: [],
    register: (pageContext) => set({ pageContext }),
    clear: () => set({ pageContext: [] }),
  }),
});

const chipLabels = () => langyPageContext.getState().pageContext.map(({ label }) => label);

/** A member who may ask Langy, with Langy on unless `langyOn` says otherwise. */
function langyMember({ langyOn = true }: { langyOn?: boolean } = {}) {
  return {
    flags: { release_dashboards: true, release_langy_enabled: langyOn },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS, "langy:create"],
    projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
  };
}

/** Makes "Weekly costs" in the library's New dashboard dialog and waits for it to open. */
async function createWeeklyCosts(host: NavigatingHost) {
  renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls: [] }) });
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
  if (!newDashboard) throw new Error("no New dashboard button");
  await user.click(newDashboard);
  const name = await screen.findByRole("textbox");
  await user.clear(name);
  await user.type(name, "Weekly costs");
  await user.click(screen.getByRole("button", { name: "Create" }));
  return screen.findByRole("heading", { name: "Weekly costs" });
}

/** A host whose Langy refuses to start a chat. */
class ChatStartFailsHost extends NavigatingHost {
  override startLangyChat(): void {
    throw new Error("Langy could not start a chat");
  }
}

describe("Langy and a board made in the New dashboard dialog", () => {
  describe("when Langy is on for the member", () => {
    /** @scenario "Creating a board starts a new Langy chat about it" */
    it("starts a new chat titled with the board's name, about its data, beside its chip", async () => {
      const host = new NavigatingHost(langyMember());

      await createWeeklyCosts(host);

      await waitFor(() =>
        expect(host.langyChats).toEqual([
          {
            title: "Weekly costs",
            intro: "I read this board, its data and its period.",
            topic: "About this board",
            questions: SUGGESTED_QUESTIONS,
          },
        ]),
      );
      expect(host.langyAsks).toEqual([]);
      await waitFor(() =>
        expect(chipLabels()).toEqual([
          expect.stringMatching(/^dashboard: Weekly costs · \S+ · \S+/),
        ]),
      );
    });
  });

  describe("when Langy cannot start a chat", () => {
    /** @scenario "A board is still made when Langy cannot start a chat" */
    it("makes and opens the board, asking Langy nothing, when Langy is off", async () => {
      const host = new NavigatingHost(langyMember({ langyOn: false }));

      expect(await createWeeklyCosts(host)).toBeInTheDocument();

      expect(host.navigations).toEqual(["/dashboards/board-new"]);
      expect(host.langyChats).toEqual([]);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    /** @scenario "A board is still made when Langy cannot start a chat" */
    it("makes and opens the board, telling the member nothing, when the start is refused", async () => {
      const host = new ChatStartFailsHost(langyMember());

      expect(await createWeeklyCosts(host)).toBeInTheDocument();

      expect(host.navigations).toEqual(["/dashboards/board-new"]);
      expect(host.failures).toEqual([]);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  describe("when the member opens a board they already have", () => {
    /** @scenario "Opening a board I already have keeps the chat I have open" */
    it("starts no new chat and only hands Langy that board's chip", async () => {
      const host = new NavigatingHost(langyMember());
      host.dashboardId = "board-stored";
      const existing = [{ id: "board-stored", name: "Agent health", scope: "PROJECT" }];
      renderDashboards({
        element: <Pages host={host} />,
        host,
        answer: server({ calls: [], existing }),
      });

      await screen.findByRole("heading", { name: "Agent health" });

      await waitFor(() =>
        expect(chipLabels()).toEqual([expect.stringMatching(/^dashboard: Agent health · /)]),
      );
      expect(host.langyChats).toEqual([]);
      expect(host.langyAsks).toEqual([]);
    });
  });
});
