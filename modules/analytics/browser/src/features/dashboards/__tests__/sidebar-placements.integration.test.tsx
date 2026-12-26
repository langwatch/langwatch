/**
 * @vitest-environment jsdom
 * Add existing and Remove from <area> in every product's sidebar (ADR-003, Revisions R4 to R8),
 * over the real tRPC hooks and a transport that keeps my placements as the server would. Every
 * sidebar, Dashboards' too, renders over one cache, as in the shell.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { SidebarStarsSection } from "../ui/sections/sidebar-stars-section.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
const OPS = { id: "proj-ops", slug: "ops-abc123", name: "Ops" };
const ACME = "org-1";
const ME = "user-1";

const board = ({
  id,
  name,
  homeProduct,
  project = SHOP,
  scope = "ORGANIZATION",
  updatedAt = "2026-11-01T00:00:00.000Z",
  ...rest
}: {
  id: string;
  name: string;
  homeProduct: "me" | "llm-ops" | "gateway" | "governance" | null;
  project?: typeof SHOP | null;
  scope?: string;
  updatedAt?: string;
  createdById?: string;
  myDashboardOfUserId?: string;
}) => ({
  id,
  name,
  description: null,
  createdById: "someone",
  ownerName: null,
  scope,
  homeProduct,
  updatedAt: new Date(updatedAt),
  project,
  openProject: project,
  isStarred: false,
  ...rest,
});

const TEAM_SPEND = board({ id: "board-team", name: "Team spend", homeProduct: "me" });
const AGENT_HEALTH = board({ id: "board-health", name: "Agent health", homeProduct: "llm-ops" });
const MY_DASHBOARD = board({
  id: "board-mine",
  name: "My dashboard",
  homeProduct: "llm-ops",
  scope: "PRIVATE",
  createdById: ME,
  myDashboardOfUserId: ME,
});

type Sidebar = { area: string; projectId?: string };
type Placements = { addedIds: string[]; removedIds: string[] };

/** The member's grants: may create, edit and delete in Shop, which is in view. */
const editor = () =>
  new StubAnalyticsHost({
    project: { ...SHOP, hasFirstMessage: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    projectPermissions: {
      [SHOP.id]: ["analytics:view", "analytics:create", "analytics:update", "analytics:delete"],
    },
  });

afterEach(() => cleanup());

const AREAS = ["Coding agents", "Shop", "Gateway", "Governance", "Dashboards"] as const;
type Area = (typeof AREAS)[number];

/**
 * Holds the server's answers while switched on: a placements read answers what was stored when it
 * was asked, a removal is stored only once let go.
 */
type Gate = {
  reads: boolean;
  writes: boolean;
  heldReads: (() => void)[];
  heldWrites: (() => void)[];
};

const holding = (gate: Gate | undefined, kind: "reads" | "writes", answer: () => unknown) => {
  if (!gate?.[kind]) return Promise.resolve(answer());
  const held = kind === "reads" ? gate.heldReads : gate.heldWrites;
  const now = kind === "reads" ? answer() : void 0;
  return new Promise((resolve) => held.push(() => resolve(kind === "reads" ? now : answer())));
};

/**
 * Every sidebar, and a server that stores my placements. `refuse` names the writes it refuses;
 * `gate` holds answers back.
 */
function render({
  listed = [TEAM_SPEND, AGENT_HEALTH],
  placements = [],
  refuse = [],
  host = editor(),
  gate,
}: {
  listed?: readonly ReturnType<typeof board>[];
  placements?: readonly { sidebar: Sidebar; addedIds: string[]; removedIds: string[] }[];
  refuse?: readonly string[];
  host?: StubAnalyticsHost;
  gate?: Gate;
} = {}) {
  const stored = new Map<string, { sidebar: Sidebar } & Placements>(
    placements.map((placing) => [JSON.stringify(placing.sidebar), structuredClone(placing)]),
  );
  const place = (sidebar: Sidebar, ids: readonly string[], to: "added" | "removed") => {
    const key = JSON.stringify(sidebar);
    const current = stored.get(key) ?? { sidebar, addedIds: [], removedIds: [] };
    const others = (list: readonly string[]) => list.filter((id) => !ids.includes(id));
    stored.set(key, {
      sidebar,
      addedIds: to === "added" ? [...others(current.addedIds), ...ids] : others(current.addedIds),
      removedIds:
        to === "removed" ? [...others(current.removedIds), ...ids] : others(current.removedIds),
    });
    return Promise.resolve({ success: true });
  };
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    if (refuse.includes(call.path)) return Promise.reject(new UiProcedureRefusal("internal", 500));
    const input = call.input as {
      sidebar: Sidebar;
      dashboardIds: string[];
      dashboardId: string;
      star: { dashboardId: string };
    };
    switch (call.path) {
      case "boards.listInOrganization":
        return Promise.resolve(listed);
      case "boards.storeProjects":
        return Promise.resolve([SHOP]);
      case "boards.sidebarOrder":
        return Promise.resolve({ dashboardIds: [] });
      case "boards.getAll":
      case "boards.listStarred":
        return Promise.resolve([]);
      case "organization.getScopeGraph":
        return Promise.resolve([]);
      case "boards.sidebarPlacements":
        return holding(gate, "reads", () => structuredClone({ sidebars: [...stored.values()] }));
      case "boards.addToSidebar":
        return place(input.sidebar, input.dashboardIds, "added");
      case "boards.removeFromSidebar":
        return holding(gate, "writes", () => place(input.sidebar, [input.dashboardId], "removed"));
      default:
        return NO_PROCEDURES(call);
    }
  };
  const element = (
    <>
      <div data-testid="Coding agents">
        <ProductDashboardsSection product="me" />
      </div>
      <div data-testid="Shop">
        <ProductDashboardsSection product="llm-ops" />
      </div>
      <div data-testid="Gateway">
        <ProductDashboardsSection product="gateway" />
      </div>
      <div data-testid="Governance">
        <ProductDashboardsSection product="governance" />
      </div>
      <div data-testid="Dashboards">
        <SidebarStarsSection />
      </div>
    </>
  );
  renderDashboards({ element, host, answer });
  return { host, calls, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** An area's section once it drew; `hidden`, so a section behind an open dialog is found. */
async function section(area: Area): Promise<HTMLElement> {
  const holder = screen.getByTestId(area);
  return within(holder).findByRole("region", { name: "Dashboards", hidden: true });
}

/** The rows' links a section lists; none once it says why it has none. */
async function linksIn(area: Area): Promise<HTMLElement[]> {
  const list = within(await section(area)).queryByRole("list", { hidden: true });
  return list ? within(list).queryAllByRole("link", { hidden: true }) : [];
}

async function listedIn(area: Area): Promise<(string | null)[]> {
  return (await linksIn(area)).map((link) => link.textContent);
}

type User = ReturnType<typeof userEvent.setup>;

async function openPlus(user: User, area: Area) {
  await user.click(
    await within(await section(area)).findByRole("button", { name: "Add a dashboard" }),
  );
}

async function openAddExisting(user: User, area: Area = "Coding agents") {
  await openPlus(user, area);
  await user.click(await screen.findByRole("menuitem", { name: /Add existing/ }));
  return screen.findByRole("dialog", { name: `Add to ${area}` });
}

async function rowMenu(user: User, name: string, area: Area = "Coding agents") {
  const inSection = within(await section(area));
  await user.click(await inSection.findByRole("button", { name: `Actions for ${name}` }));
  return (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
}

async function closeMenus(user: User) {
  await user.keyboard("{Escape}");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

const inputsTo = (calls: readonly UiProcedureCall[], path: string) =>
  calls.filter((call) => call.path === path).map((call) => call.input);

/** Any write that would change a board itself: none of these places only my sidebar. */
const boardWrites = (calls: readonly UiProcedureCall[]) =>
  calls
    .map((call) => call.path)
    .filter((path) => /\.(create|createAtScope|update|move|delete|setScope)$/.test(path));

describe('every product\'s "+"', () => {
  /** @scenario Every product's "+" offers New dashboard and Add existing */
  it.each(["Coding agents", "Shop", "Gateway", "Governance"] as const)(
    "offers both in %s, and New dashboard opens the dialog for that product",
    async (area) => {
      const { user } = render();

      await openPlus(user, area);
      const newDashboard = await screen.findByRole("menuitem", { name: /New dashboard/ });
      const addExisting = screen.getByRole("menuitem", { name: /Add existing/ });
      expect(newDashboard).toHaveTextContent("Opens the New dashboard dialog");
      expect(addExisting).toHaveTextContent("Pick a dashboard you can see");

      await user.click(newDashboard);
      const dialog = await screen.findByRole("dialog", { name: "New dashboard" });
      expect(within(dialog).getByRole("textbox", { name: "Product" })).toHaveValue(area);
      expect(dialog).toHaveTextContent(`Shows in the ${area} menu.`);
    },
  );

  /** @scenario Every product's "+" offers New dashboard and Add existing */
  it("is New dashboard alone in Dashboards, which lists what is made there", async () => {
    const { user, host } = render();
    const dashboards = within(await section("Dashboards"));

    expect(dashboards.queryByRole("button", { name: "Add a dashboard" })).toBeNull();
    await user.click(await dashboards.findByRole("button", { name: "New dashboard" }));

    expect(host.navigations).toEqual(["/dashboards?new=1"]);
  });
});

describe("each sidebar's rows", () => {
  /** @scenario "A board opens in the chrome of the sidebar I opened it from" */
  it("link to their area's address, and Dashboards to the board's own", async () => {
    const mine = board({ id: "board-week", name: "My week", homeProduct: null, scope: "PRIVATE" });
    const gatewayBoard = board({ id: "board-gw", name: "Gateway spend", homeProduct: "gateway" });
    render({ listed: [TEAM_SPEND, AGENT_HEALTH, mine, gatewayBoard] });
    const href = async (area: Area) =>
      (await linksIn(area)).map((link) => link.getAttribute("href"));

    await waitFor(async () =>
      expect(await href("Coding agents")).toEqual(["/coding-agents/dashboards/board-team"]),
    );
    expect(await href("Shop")).toEqual([`/${SHOP.slug}/dashboards/board-health`]);
    expect(await href("Gateway")).toEqual(["/gateway/dashboards/board-gw"]);
    expect(await href("Dashboards")).toEqual(["/dashboards/board-week"]);
  });

  /** @scenario "A board of another project opens at its own address from a project's sidebar" */
  it("open another project's Only me and Project boards at /dashboards/<id> from Shop's sidebar", async () => {
    const onlyMeInOps = board({
      id: "board-ops-notes",
      name: "Ops notes",
      homeProduct: "llm-ops",
      project: OPS,
      scope: "PRIVATE",
      createdById: ME,
    });
    const projectInOps = board({
      id: "board-ops-team",
      name: "Ops team",
      homeProduct: "llm-ops",
      project: OPS,
      scope: "PROJECT",
    });
    const organizationInOps = board({
      id: "board-ops-org",
      name: "Ops overview",
      homeProduct: "llm-ops",
      project: OPS,
    });
    const { host, user } = render({
      listed: [AGENT_HEALTH, onlyMeInOps, projectInOps, organizationInOps],
      placements: [
        {
          sidebar: { area: "llm-ops", projectId: SHOP.id },
          addedIds: [projectInOps.id],
          removedIds: [],
        },
      ],
    });
    const shop = within(await section("Shop"));

    for (const name of ["Ops notes", "Ops team", "Ops overview", "Agent health"]) {
      await user.click(await shop.findByRole("link", { name: new RegExp(`^${name},`) }));
    }

    expect(host.navigations).toEqual([
      "/dashboards/board-ops-notes",
      "/dashboards/board-ops-team",
      `/${SHOP.slug}/dashboards/board-ops-org`,
      `/${SHOP.slug}/dashboards/board-health`,
    ]);
  });
});

describe("Add existing", () => {
  const many = Array.from({ length: 11 }, (_, index) =>
    board({
      id: `board-${index}`,
      name: `Board ${String(index).padStart(2, "0")}`,
      homeProduct: "gateway",
      updatedAt: `2026-11-${String(index + 2).padStart(2, "0")}T00:00:00.000Z`,
    }),
  );

  /** @scenario "Add existing is the full dashboards table" */
  it("is the whole table, searched, sorted and paged, with no star or row menu", async () => {
    const { user } = render({ listed: [TEAM_SPEND, AGENT_HEALTH, ...many] });
    const dialog = within(await openAddExisting(user));

    expect(dialog.getByRole("searchbox", { name: "Search dashboards" })).toBeVisible();
    const headers = dialog.getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Select", "Name", "Product", "Shared with", "Owner", "Updated"]);
    expect(dialog.queryByRole("button", { name: /the sidebar$/ })).toBeNull();
    expect(dialog.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    expect(dialog.getByText("1 to 10 of 13 dashboards")).toBeVisible();
    expect(dialog.getByText("Page 1 of 2")).toBeVisible();

    await user.click(dialog.getByRole("button", { name: "Next page" }));
    expect(dialog.getByText("11 to 13 of 13 dashboards")).toBeVisible();
    expect(dialog.getByText("Page 2 of 2")).toBeVisible();

    await user.type(dialog.getByRole("searchbox", { name: "Search dashboards" }), "Board 00");
    expect(dialog.getByText("1 to 1 of 1 dashboard")).toBeVisible();
    expect(dialog.getByRole("checkbox", { name: "Select Board 00" })).toBeVisible();

    await user.clear(dialog.getByRole("searchbox", { name: "Search dashboards" }));
    await user.click(dialog.getByRole("button", { name: /^Name/ }));
    await user.click(dialog.getByRole("button", { name: /^Name/ }));
    const firstRow = () => dialog.getAllByRole("checkbox")[0];
    expect(firstRow()).toHaveAccessibleName("Select Team spend");
    await user.click(dialog.getByRole("button", { name: /^Updated/ }));
    expect(firstRow()).toHaveAccessibleName("Select Board 10");
  });

  /** @scenario "Add existing is the full dashboards table" */
  it("in a project, is Add to <project> over that project's boards alone", async () => {
    const opsBoard = board({ id: "board-ops", name: "Ops board", homeProduct: "me", project: OPS });
    const { user } = render({ listed: [TEAM_SPEND, AGENT_HEALTH, opsBoard] });
    const dialog = within(await openAddExisting(user, "Shop"));

    expect(dialog.getAllByRole("checkbox")).toHaveLength(2);
    expect(dialog.getByRole("checkbox", { name: "Select Team spend" })).toBeVisible();
    expect(dialog.getByRole("checkbox", { name: "Select Agent health" })).toBeVisible();
    expect(dialog.queryByRole("checkbox", { name: "Select Ops board" })).toBeNull();
    await user.type(dialog.getByRole("searchbox", { name: "Search dashboards" }), "Ops");
    expect(dialog.queryByRole("checkbox", { name: "Select Ops board" })).toBeNull();
    expect(dialog.getByText("0 dashboards")).toBeVisible();
  });

  /** @scenario "A dashboard with no product is listed only under Dashboards" */
  it("leaves out a dashboard with no product, which lists under Dashboards alone", async () => {
    const mine = board({ id: "board-week", name: "My week", homeProduct: null, scope: "PRIVATE" });
    const { user } = render({ listed: [TEAM_SPEND, AGENT_HEALTH, mine] });
    const dialog = within(await openAddExisting(user));

    expect(dialog.queryByRole("checkbox", { name: "Select My week" })).toBeNull();
    expect(dialog.getByText("1 to 2 of 2 dashboards")).toBeVisible();
  });

  /** @scenario "Add existing is the full dashboards table" */
  it("says Already here of a board my Coding agents sidebar lists, and its tick is disabled", async () => {
    const { user } = render();
    const dialog = within(await openAddExisting(user));

    const teamSpend = dialog.getByRole("checkbox", { name: "Select Team spend" });
    expect(teamSpend).toBeDisabled();
    expect(teamSpend.closest("tr")).toHaveTextContent("Already here");
    expect(dialog.getByRole("checkbox", { name: "Select Agent health" })).toBeEnabled();
  });

  /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
  it("lists the ticked board in my Coding agents at once, keeping it in Shop and unchanged", async () => {
    const { user, calls, host } = render();
    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual(["Team spend"]));
    const dialog = within(await openAddExisting(user));
    expect(dialog.getByRole("button", { name: "Add dashboards" })).toBeDisabled();

    await user.click(dialog.getByRole("checkbox", { name: "Select Agent health" }));
    await user.click(dialog.getByRole("button", { name: "Add 1 dashboard" }));

    await waitFor(async () =>
      expect(await listedIn("Coding agents")).toEqual(["Team spend", "Agent health"]),
    );
    expect(await listedIn("Shop")).toEqual(["Agent health"]);
    expect(screen.queryByRole("dialog", { name: "Add to Coding agents" })).toBeNull();
    expect(host.successes.map(({ title }) => title)).toContain("Added to Coding agents");
    expect(inputsTo(calls, "boards.addToSidebar")).toEqual([
      { organizationId: ACME, sidebar: { area: "me" }, dashboardIds: [AGENT_HEALTH.id] },
    ]);
    expect(boardWrites(calls)).toEqual([]);
  });

  /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
  it("adds nothing on Cancel", async () => {
    const { user, calls } = render();
    const dialog = within(await openAddExisting(user));

    await user.click(dialog.getByRole("checkbox", { name: "Select Agent health" }));
    await user.click(dialog.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.map((call) => call.path)).not.toContain("boards.addToSidebar");
    expect(await listedIn("Coding agents")).toEqual(["Team spend"]);
  });

  /** @scenario "Add existing brings back a board I removed" */
  it("offers a board I removed, with no Already here, and lists it again once added", async () => {
    const { user } = render({
      placements: [{ sidebar: { area: "me" }, addedIds: [], removedIds: [TEAM_SPEND.id] }],
    });
    // Homed boards draw first; my stored placements merge in once read.
    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual([]));
    const dialog = within(await openAddExisting(user));

    const teamSpend = dialog.getByRole("checkbox", { name: "Select Team spend" });
    expect(teamSpend).toBeEnabled();
    expect(teamSpend.closest("tr")).not.toHaveTextContent("Already here");
    await user.click(teamSpend);
    await user.click(dialog.getByRole("button", { name: "Add 1 dashboard" }));

    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual(["Team spend"]));
  });
});

describe("a sidebar row's menu", () => {
  /** @scenario "A sidebar row's menu offers Remove from its area, and no Shows in" */
  it("offers Remove from that area after Duplicate and before Delete, and no Shows in", async () => {
    const gatewayBoard = board({ id: "board-gw", name: "Gateway spend", homeProduct: "gateway" });
    const { user } = render({ listed: [TEAM_SPEND, AGENT_HEALTH, gatewayBoard] });

    for (const [area, name] of [
      ["Coding agents", "Team spend"],
      ["Shop", "Agent health"],
      ["Gateway", "Gateway spend"],
    ] as const) {
      const items = await rowMenu(user, name, area);
      const at = (label: string) => items.findIndex((item) => item.includes(label));
      expect(at("Duplicate")).toBeLessThan(at(`Remove from ${area}`));
      expect(at(`Remove from ${area}`)).toBeLessThan(at("Delete"));
      expect(items.some((item) => item.includes("Shows in"))).toBe(false);
      await closeMenus(user);
    }
  });

  /** @scenario "No screen stars a dashboard" */
  it("offers no star and no Remove in the Dashboards sidebar", async () => {
    const mine = board({ id: "board-week", name: "My week", homeProduct: null, scope: "PRIVATE" });
    const { user } = render({ listed: [mine] });

    const items = await rowMenu(user, "My week", "Dashboards");

    expect(items.filter((item) => /star|remove/i.test(item))).toEqual([]);
  });

  /** @scenario "A sidebar row's menu offers Remove from its area, and no Shows in" */
  it("offers Remove from Coding agents on a board I may only view", async () => {
    const viewer = new StubAnalyticsHost({
      project: { ...SHOP, hasFirstMessage: true },
      projectPermissions: { [SHOP.id]: ["analytics:view"] },
    });
    const { user } = render({ host: viewer });

    const items = await rowMenu(user, "Team spend");

    expect(items.some((item) => item.includes("Remove from Coding agents"))).toBe(true);
    expect(items.some((item) => item.includes("Delete"))).toBe(false);
  });
});

describe("Remove from <area>", () => {
  /** @scenario "Remove from <area> takes a board out of that sidebar, for me only" */
  it("takes the board out of that sidebar at once, deleting and changing nothing", async () => {
    const { user, calls, host } = render();

    await rowMenu(user, "Team spend");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));
    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual([]));
    await rowMenu(user, "Agent health", "Shop");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Shop/ }));
    await waitFor(async () => expect(await listedIn("Shop")).toEqual([]));

    expect(host.successes.map(({ title }) => title)).toEqual([
      "Removed from Coding agents",
      "Removed from Shop",
    ]);
    expect(inputsTo(calls, "boards.removeFromSidebar")).toEqual([
      { organizationId: ACME, sidebar: { area: "me" }, dashboardId: TEAM_SPEND.id },
      {
        organizationId: ACME,
        sidebar: { area: "llm-ops", projectId: SHOP.id },
        dashboardId: AGENT_HEALTH.id,
      },
    ]);
    expect(boardWrites(calls)).toEqual([]);
  });

  /** @scenario "Remove from <area> takes a board out of that sidebar, for me only" */
  it("stays out when a read asked before the removal answers after it", async () => {
    const gate: Gate = { reads: false, writes: false, heldReads: [], heldWrites: [] };
    const { user } = render({
      placements: [{ sidebar: { area: "me" }, addedIds: [AGENT_HEALTH.id], removedIds: [] }],
      gate,
    });
    await waitFor(async () =>
      expect(await listedIn("Coding agents")).toEqual(["Team spend", "Agent health"]),
    );

    // The first removal's re-read is held, still listing Agent health.
    gate.reads = true;
    await rowMenu(user, "Team spend");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));
    await waitFor(() => expect(gate.heldReads).not.toEqual([]));
    gate.writes = true;
    await rowMenu(user, "Agent health");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));
    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual([]));

    await act(async () => {
      for (const release of gate.heldReads.splice(0)) release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await listedIn("Coding agents")).toEqual([]);

    gate.reads = false;
    await act(async () => {
      for (const release of gate.heldWrites.splice(0)) release();
    });
    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual([]));
  });

  /** @scenario "Removing a board I added takes it out again" */
  it("takes a board I added out of Coding agents and leaves it in Shop", async () => {
    const { user } = render({
      placements: [{ sidebar: { area: "me" }, addedIds: [AGENT_HEALTH.id], removedIds: [] }],
    });
    await waitFor(async () =>
      expect(await listedIn("Coding agents")).toEqual(["Team spend", "Agent health"]),
    );

    await rowMenu(user, "Agent health");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));

    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual(["Team spend"]));
    expect(await listedIn("Shop")).toEqual(["Agent health"]);
  });
});

describe("My dashboard", () => {
  /** @scenario "I can remove My dashboard from my sidebar like any other board" */
  it("leaves my Shop sidebar, is not deleted or remade, and Add existing brings it back", async () => {
    const { user, calls, host } = render({ listed: [MY_DASHBOARD, AGENT_HEALTH] });
    await waitFor(async () =>
      expect(await listedIn("Shop")).toEqual(["My dashboard", "Agent health"]),
    );

    await rowMenu(user, "My dashboard", "Shop");
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: /Remove from Shop/ }));

    await waitFor(async () => expect(await listedIn("Shop")).toEqual(["Agent health"]));
    await waitFor(() =>
      expect(host.successes.map(({ title }) => title)).toEqual(["Removed from Shop"]),
    );
    expect(boardWrites(calls)).toEqual([]);

    const dialog = within(await openAddExisting(user, "Shop"));
    await user.click(dialog.getByRole("checkbox", { name: "Select My dashboard" }));
    await user.click(dialog.getByRole("button", { name: "Add 1 dashboard" }));
    await waitFor(async () =>
      expect(await listedIn("Shop")).toEqual(["My dashboard", "Agent health"]),
    );
  });
});

describe("a failed add or remove", () => {
  /** @scenario "A failed add or remove changes nothing" */
  it("keeps the dialog open with my ticks and says the boards were not added", async () => {
    const { user } = render({ refuse: ["boards.addToSidebar"] });
    const dialog = within(await openAddExisting(user));

    await user.click(dialog.getByRole("checkbox", { name: "Select Agent health" }));
    await user.click(dialog.getByRole("button", { name: "Add 1 dashboard" }));

    expect(await dialog.findByRole("alert")).toHaveTextContent("The dashboards were not added.");
    expect(dialog.getByRole("checkbox", { name: "Select Agent health" })).toBeChecked();
    expect(dialog.getByRole("button", { name: "Add 1 dashboard" })).toBeEnabled();
    expect(await listedIn("Coding agents")).toEqual(["Team spend"]);
  });

  /** @scenario "A failed add or remove changes nothing" */
  it("keeps the board in the sidebar and says it was not removed", async () => {
    const { user, host } = render({ refuse: ["boards.removeFromSidebar"] });

    await rowMenu(user, "Team spend");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));

    await waitFor(() =>
      expect(host.failures.map(({ fallbackTitle }) => fallbackTitle)).toEqual([
        "Couldn't remove Team spend from Coding agents",
      ]),
    );
    expect(await listedIn("Coding agents")).toEqual(["Team spend"]);
  });
});
