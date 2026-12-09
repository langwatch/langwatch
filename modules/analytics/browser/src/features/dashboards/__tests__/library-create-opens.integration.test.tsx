/**
 * @vitest-environment jsdom
 * A library-made board opens at once, unsaved; its first edit stores it at the picked scope and
 * product, never answering "deleted or isn't shared". The dialog starts a new Langy chat about
 * it; opening a stored board keeps the chat open.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { defineSlice } from "@langwatch/browser-host/global-store";
import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { LANGY_PAGE_CONTEXT_SLICE, type LangyPageContextState } from "@langwatch/langy-contract";
import { act, screen, waitFor } from "@testing-library/react";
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
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

// jsdom loads no stylesheet, so the theme colours the new widget's chart frame reads have no value.
vi.mock(import("@langwatch/design-system/color-mode"), async (importOriginal) => ({
  ...(await importOriginal()),
  getRawColorValue: () => "#123456",
}));

const IN_VIEW = { id: "proj-1", slug: "test-project", name: "Test Project" };
const UNAVAILABLE = "This dashboard was deleted or isn't shared with you.";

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
      {host.dashboardId ? <OrganizationBoardScreen /> : <DashboardsLibraryScreen />}
    </AnalyticsHostProvider>
  );
}

/** The server: the new board is in every read made after the create, and in none before. */
function server({
  calls,
  stored = Promise.resolve(),
  existing = [],
}: {
  calls: UiProcedureCall[];
  /** Held until it settles, so the store is still waiting on the server. */
  stored?: Promise<void>;
  /** Boards stored before the test starts. */
  existing?: readonly { id: string; name: string; scope: string }[];
}) {
  const made: { id: string; name: string; scope: string; description?: string | null }[] = [
    ...existing,
  ];
  const listed = () =>
    made.map(({ id, name, scope, description = null }) => ({
      id,
      projectId: IN_VIEW.id,
      name,
      description,
      createdById: "user-1",
      scope,
      organizationId: scope === "ORGANIZATION" ? "org-1" : null,
      ownerProject: null,
      isStarred: false,
      updatedAt: new Date("2026-11-01"),
    }));
  return (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    const input = call.input as { name?: string; scope?: string; dashboardId?: string };
    switch (call.path) {
      case "boards.storeProjects":
        return Promise.resolve([IN_VIEW]);
      case "boards.listInOrganization":
      case "boards.listStarred":
      case "dashboardWidgets.list":
        return Promise.resolve([]);
      case "boards.star":
        return Promise.resolve({ success: true });
      case "boards.getAll":
        return Promise.resolve(listed());
      case "boards.update": {
        const board = made.find(({ id }) => id === input.dashboardId);
        if (board && "description" in input) {
          board.description = (input as { description?: string | null }).description ?? null;
        }
        return Promise.resolve({ ...listed()[0], ...input });
      }
      case "boards.createAtScope": {
        const board = { id: "board-new", name: String(input.name), scope: String(input.scope) };
        made.push(board);
        return stored.then(() => ({ ...listed()[0], ...board }));
      }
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

describe("a board made in the library", () => {
  describe.each(["Only me", "Organization"])("when it is made %s", (visibility) => {
    /** @scenario "A board made in the library is made at its scope in one write" */
    it("opens unsaved, stores it on the first edit at its scope, and never reads as deleted", async () => {
      const host = new NavigatingHost({
        projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      });
      const seen = { unavailable: false };
      const watcher = new MutationObserver(() => {
        if (document.body.textContent?.includes(UNAVAILABLE)) seen.unavailable = true;
      });
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
      const calls: UiProcedureCall[] = [];
      renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls }) });
      const user = userEvent.setup({ pointerEventsCheck: 0 });

      const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
      if (!newDashboard) throw new Error("no New dashboard button");
      await user.click(newDashboard);
      await user.click(await screen.findByRole("radio", { name: new RegExp(visibility) }));
      await user.click(screen.getByRole("button", { name: "Create" }));

      const heading = await screen.findByRole("heading", { name: "Untitled dashboard 1" });
      expect(host.navigations).toEqual(["/dashboards/new"]);
      expect(calls.filter(({ path }) => path.startsWith("boards.create"))).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Add a description" }));
      await user.type(
        screen.getByRole("textbox", { name: "Dashboard description" }),
        "Weekly costs{Enter}",
      );

      await waitFor(() => expect(host.replacements).toEqual(["/dashboards/board-new"]));
      watcher.disconnect();
      const scope = visibility === "Only me" ? "PRIVATE" : "ORGANIZATION";
      expect(
        calls.filter(({ path }) => path === "boards.createAtScope").map(({ input }) => input),
      ).toEqual([
        { projectId: IN_VIEW.id, name: "Untitled dashboard 1", scope, homeProduct: "llm-ops" },
      ]);
      expect(calls.filter(({ path }) => path === "boards.create")).toEqual([]);
      expect(heading).toBeInTheDocument();
      expect(seen.unavailable).toBe(false);
      expect(await screen.findByRole("button", { name: "Weekly costs" })).toBeInTheDocument();
    });
  });

  /** @scenario "Create from the library with a name, product and who can see it" */
  it("stores it homed in the product picked, under the name typed, once it is edited", async () => {
    const host = new NavigatingHost({
      projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
    });
    const calls: UiProcedureCall[] = [];
    renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls }) });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
    if (!newDashboard) throw new Error("no New dashboard button");
    await user.click(newDashboard);
    await user.selectOptions(await screen.findByRole("combobox", { name: "Product" }), "gateway");
    await user.clear(screen.getByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "Gateway spend");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await screen.findByRole("heading", { name: "Gateway spend" });
    await user.click(screen.getByRole("button", { name: "Add a description" }));
    await user.type(
      screen.getByRole("textbox", { name: "Dashboard description" }),
      "Per team{Enter}",
    );

    await waitFor(() => expect(host.replacements).toEqual(["/dashboards/board-new"]));
    const made = calls.filter(({ path }) => path === "boards.createAtScope");
    expect(made.map(({ input }) => input)).toEqual([
      {
        projectId: IN_VIEW.id,
        name: "Gateway spend",
        scope: "ORGANIZATION",
        homeProduct: "gateway",
      },
    ]);
    expect(await screen.findByRole("button", { name: "Per team" })).toBeInTheDocument();
  });

  // The v4 star at once (dashboards-v4 item 4); Create storing it at once is item 6.
  it("stars it for the Dashboards sidebar in the project it is stored in, once stored", async () => {
    const host = new NavigatingHost({
      projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
    });
    const calls: UiProcedureCall[] = [];
    renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls }) });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
    if (!newDashboard) throw new Error("no New dashboard button");
    await user.click(newDashboard);
    await user.selectOptions(await screen.findByRole("combobox", { name: "Product" }), "gateway");
    await user.clear(screen.getByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "Weekly costs");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByRole("heading", { name: "Weekly costs" });
    await user.click(screen.getByRole("button", { name: "Add a description" }));
    await user.type(screen.getByRole("textbox", { name: "Dashboard description" }), "Spend{Enter}");

    await waitFor(() =>
      expect(calls.filter(({ path }) => path === "boards.star").map(({ input }) => input)).toEqual([
        { projectId: IN_VIEW.id, star: { kind: "board", dashboardId: "board-new" } },
      ]),
    );
    expect(host.failures).toEqual([]);
  });

  /** @scenario "Building a widget myself on a new board from Dashboards keeps me in Dashboards" */
  /** @scenario "The widget editor stays open when the draft is stored" */
  it('keeps the page and the widget editor while "I\'ll build it myself" stores the draft', async () => {
    const host = new NavigatingHost({
      flags: { release_dashboards: true, release_langy_enabled: true },
      permissions: [...ANALYTICS_MEMBER_PERMISSIONS, "langy:create"],
      projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
    });
    const seen = { blank: false };
    renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls: [] }) });
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
    if (!newDashboard) throw new Error("no New dashboard button");
    await user.click(newDashboard);
    await user.click(await screen.findByRole("radio", { name: /Organization/ }));
    await user.click(screen.getByRole("button", { name: "Create" }));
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
    // The draft's address, then the stored board's in its place, still carrying the open editor.
    expect(host.navigations).toEqual(["/dashboards/new", "/dashboards/board-new?editWidget=new"]);
    expect(seen.blank).toBe(false);
    expect(screen.getByRole("tab", { name: "API / MCP" })).toBeInTheDocument();
  });

  describe("when the library is opened at ?new=1", () => {
    /** @scenario "The library opened to create a dashboard opens its create dialog" */
    it("opens the create dialog, drops the key in place, and the new board opens unsaved", async () => {
      const host = new NavigatingHost({
        projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      });
      host.query = { new: "1" };
      renderDashboards({ element: <Pages host={host} />, host, answer: server({ calls: [] }) });
      const user = userEvent.setup({ pointerEventsCheck: 0 });

      await user.click(await screen.findByRole("radio", { name: /Organization/ }));
      expect(host.queryWrites).toEqual([{ query: {}, replace: true }]);
      await user.click(screen.getByRole("button", { name: "Create" }));

      const heading = await screen.findByRole("heading", { name: "Untitled dashboard 1" });
      expect(heading).toBeInTheDocument();
      expect(host.navigations).toEqual(["/dashboards/new"]);
    });
  });

  describe("when the store is still waiting on the server", () => {
    /** A server answer the test lets go of. */
    function heldAnswer() {
      let resolve: () => void = () => void 0;
      const promise = new Promise<void>((settle) => {
        resolve = settle;
      });
      return { promise, resolve };
    }

    /** Opens a new board from the library and starts "I'll build it myself" on it. */
    async function startBuildingOnADraft(stored: Promise<void>) {
      const host = new NavigatingHost({
        flags: { release_dashboards: true, release_langy_enabled: true },
        permissions: [...ANALYTICS_MEMBER_PERMISSIONS, "langy:create"],
        projectPermissions: { [IN_VIEW.id]: ["analytics:create", "analytics:update"] },
      });
      renderDashboards({
        element: <Pages host={host} />,
        host,
        answer: server({ calls: [], stored }),
      });
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const [newDashboard] = await screen.findAllByRole("button", { name: "New dashboard" });
      if (!newDashboard) throw new Error("no New dashboard button");
      await user.click(newDashboard);
      await user.click(await screen.findByRole("radio", { name: /Organization/ }));
      await user.click(screen.getByRole("button", { name: "Create" }));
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

    /** @scenario "Back from a new board's draft opens an older board in its own product" */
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
      expect(host.navigations).toEqual(["/dashboards/new"]);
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
class RefusingLangyHost extends NavigatingHost {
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

      expect(host.navigations).toEqual(["/dashboards/new"]);
      expect(host.langyChats).toEqual([]);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    /** @scenario "A board is still made when Langy cannot start a chat" */
    it("makes and opens the board, telling the member nothing, when the start is refused", async () => {
      const host = new RefusingLangyHost(langyMember());

      expect(await createWeeklyCosts(host)).toBeInTheDocument();

      expect(host.navigations).toEqual(["/dashboards/new"]);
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
