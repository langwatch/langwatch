/**
 * @vitest-environment jsdom
 * Add existing and Remove from <area> in the Coding agents and LLM Ops sidebars (ADR-003,
 * decision 2), over the real tRPC hooks and a transport that keeps my placements as the server
 * would. Both sections render over one cache, as in the shell.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const SHOP = { id: "proj-shop", slug: "shop-abc123", name: "Shop" };
const ACME = "org-1";

const board = ({
  id,
  name,
  homeProduct,
  updatedAt = "2026-11-01T00:00:00.000Z",
}: {
  id: string;
  name: string;
  homeProduct: "me" | "llm-ops" | "gateway";
  updatedAt?: string;
}) => ({
  id,
  name,
  description: null,
  createdById: "someone",
  ownerName: null,
  scope: "ORGANIZATION",
  homeProduct,
  updatedAt: new Date(updatedAt),
  project: SHOP,
  openProject: SHOP,
  isStarred: false,
});

const TEAM_SPEND = board({ id: "board-team", name: "Team spend", homeProduct: "me" });
const AGENT_HEALTH = board({ id: "board-health", name: "Agent health", homeProduct: "llm-ops" });

type Placements = { addedIds: string[]; removedIds: string[] };

const editor = () =>
  new StubAnalyticsHost({
    projectPermissions: {
      [SHOP.id]: ["analytics:view", "analytics:create", "analytics:update", "analytics:delete"],
    },
  });

afterEach(() => cleanup());

/** Both sidebars, and a server that stores my placements; `refuse` names writes it refuses. */
function render({
  listed = [TEAM_SPEND, AGENT_HEALTH],
  placements = {},
  refuse = [],
  host = editor(),
}: {
  listed?: readonly ReturnType<typeof board>[];
  placements?: Partial<Record<"me" | "llm-ops", Placements>>;
  refuse?: readonly string[];
  host?: StubAnalyticsHost;
} = {}) {
  const stored: Record<string, Placements> = {
    me: placements.me ?? { addedIds: [], removedIds: [] },
    "llm-ops": placements["llm-ops"] ?? { addedIds: [], removedIds: [] },
  };
  const place = (input: unknown, ids: readonly string[], to: "added" | "removed") => {
    const { homeProduct } = input as { homeProduct: string };
    const current = stored[homeProduct] ?? { addedIds: [], removedIds: [] };
    const others = (list: readonly string[]) => list.filter((id) => !ids.includes(id));
    stored[homeProduct] = {
      addedIds: to === "added" ? [...others(current.addedIds), ...ids] : others(current.addedIds),
      removedIds:
        to === "removed" ? [...others(current.removedIds), ...ids] : others(current.removedIds),
    };
    return Promise.resolve({ success: true });
  };
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    if (refuse.includes(call.path)) return Promise.reject(new UiProcedureRefusal("internal", 500));
    if (call.path === "boards.listInOrganization") return Promise.resolve(listed);
    if (call.path === "boards.storeProjects") return Promise.resolve([SHOP]);
    if (call.path === "boards.sidebarOrder") return Promise.resolve({ dashboardIds: [] });
    if (call.path === "boards.getAll" || call.path === "boards.listStarred") {
      return Promise.resolve([]);
    }
    if (call.path === "boards.sidebarPlacements") {
      const { homeProduct } = call.input as { homeProduct: string };
      return Promise.resolve(structuredClone(stored[homeProduct]));
    }
    if (call.path === "boards.addToSidebar") {
      return place(call.input, (call.input as { dashboardIds: string[] }).dashboardIds, "added");
    }
    if (call.path === "boards.removeFromSidebar") {
      return place(call.input, [(call.input as { dashboardId: string }).dashboardId], "removed");
    }
    return NO_PROCEDURES(call);
  };
  const element = (
    <>
      <ProductDashboardsSection product="me" />
      <ProductDashboardsSection product="llm-ops" />
    </>
  );
  renderDashboards({ element, host, answer });
  return { host, calls, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** A product's section once both drew; `hidden`, so a section behind an open dialog is found. */
async function section(product: "Coding agents" | "LLM Ops"): Promise<HTMLElement> {
  const regions = () => screen.getAllByRole("region", { name: "Dashboards", hidden: true });
  await waitFor(() => expect(regions()).toHaveLength(2));
  const [codingAgents, llmOps] = regions();
  const found = product === "Coding agents" ? codingAgents : llmOps;
  if (!found) throw new Error(`no ${product} section`);
  return found;
}

/** The names the section lists; none once it says "No dashboards yet". */
async function listedIn(product: "Coding agents" | "LLM Ops"): Promise<(string | null)[]> {
  const list = within(await section(product)).queryByRole("list", {
    name: "Dashboards",
    hidden: true,
  });
  if (!list) return [];
  return within(list)
    .queryAllByRole("link", { hidden: true })
    .map((link) => link.textContent);
}

async function openAddExisting(
  user: ReturnType<typeof userEvent.setup>,
  product = "Coding agents",
) {
  const inSection = within(await section(product as "Coding agents" | "LLM Ops"));
  await user.click(await inSection.findByRole("button", { name: "Add a dashboard" }));
  await user.click(await screen.findByRole("menuitem", { name: /Add existing/ }));
  return screen.findByRole("dialog", { name: `Add to ${product}` });
}

async function rowMenu(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  product = "Coding agents",
) {
  const inSection = within(await section(product as "Coding agents" | "LLM Ops"));
  await user.click(await inSection.findByRole("button", { name: `Actions for ${name}` }));
  return (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
}

const writesOf = (calls: readonly UiProcedureCall[]) =>
  calls
    .map((call) => call.path)
    .filter((path) =>
      /\.(create|createAtScope|update|move|delete|setScope|star|unstar)$/.test(path),
    );

describe('the Coding agents and LLM Ops "+"', () => {
  it("offers New dashboard and Add existing, and New dashboard opens the dialog for that product", async () => {
    for (const product of ["Coding agents", "LLM Ops"] as const) {
      const { user } = render();
      const inSection = within(await section(product));

      await user.click(await inSection.findByRole("button", { name: "Add a dashboard" }));
      const newDashboard = await screen.findByRole("menuitem", { name: /New dashboard/ });
      const addExisting = screen.getByRole("menuitem", { name: /Add existing/ });
      expect(newDashboard).toHaveTextContent("Opens the New dashboard dialog");
      expect(addExisting).toHaveTextContent("Pick a dashboard you can see");

      await user.click(newDashboard);
      const dialog = await screen.findByRole("dialog", { name: "New dashboard" });
      expect(dialog).toHaveTextContent(`Saved in ${product}`);
      cleanup();
    }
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
  it("says Already here of a board my Coding agents sidebar lists, and its tick is disabled", async () => {
    const { user } = render();
    const dialog = within(await openAddExisting(user));

    const teamSpend = dialog.getByRole("checkbox", { name: "Select Team spend" });
    expect(teamSpend).toBeDisabled();
    expect(teamSpend.closest("tr")).toHaveTextContent("Already here");
    expect(dialog.getByRole("checkbox", { name: "Select Agent health" })).toBeEnabled();
  });

  /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
  it("lists the ticked board in my Coding agents at once, keeping it in LLM Ops and unchanged", async () => {
    const { user, calls, host } = render();
    expect(await listedIn("Coding agents")).toEqual(["Team spend"]);
    const dialog = within(await openAddExisting(user));
    expect(dialog.getByRole("button", { name: "Add dashboards" })).toBeDisabled();

    await user.click(dialog.getByRole("checkbox", { name: "Select Agent health" }));
    await user.click(dialog.getByRole("button", { name: "Add 1 dashboard" }));

    await waitFor(async () =>
      expect(await listedIn("Coding agents")).toEqual(["Agent health", "Team spend"]),
    );
    expect(await listedIn("LLM Ops")).toEqual(["Agent health"]);
    expect(screen.queryByRole("dialog", { name: "Add to Coding agents" })).toBeNull();
    expect(host.successes.map(({ title }) => title)).toContain("Added to Coding agents");
    expect(calls.filter((call) => call.path === "boards.addToSidebar").map((c) => c.input)).toEqual(
      [{ organizationId: ACME, homeProduct: "me", dashboardIds: [AGENT_HEALTH.id] }],
    );
    expect(writesOf(calls)).toEqual([]);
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
    const { user } = render({ placements: { me: { addedIds: [], removedIds: [TEAM_SPEND.id] } } });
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
  it("offers Remove from that product after Duplicate and before Delete, and no Shows in", async () => {
    const { user } = render();

    for (const [product, name] of [
      ["Coding agents", "Team spend"],
      ["LLM Ops", "Agent health"],
    ] as const) {
      const items = await rowMenu(user, name, product);
      const at = (label: string) => items.findIndex((item) => item.includes(label));
      expect(at("Duplicate")).toBeLessThan(at(`Remove from ${product}`));
      expect(at(`Remove from ${product}`)).toBeLessThan(at("Delete"));
      expect(items.some((item) => item.includes("Shows in"))).toBe(false);
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  /** @scenario "A sidebar row's menu offers Remove from its area, and no Shows in" */
  it("offers Remove from Coding agents on a board I may only view", async () => {
    const viewer = new StubAnalyticsHost({ projectPermissions: { [SHOP.id]: ["analytics:view"] } });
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
    await rowMenu(user, "Agent health", "LLM Ops");
    await user.click(screen.getByRole("menuitem", { name: /Remove from LLM Ops/ }));
    await waitFor(async () => expect(await listedIn("LLM Ops")).toEqual([]));

    expect(host.successes.map(({ title }) => title)).toEqual([
      "Removed from Coding agents",
      "Removed from LLM Ops",
    ]);
    expect(
      calls.filter((call) => call.path === "boards.removeFromSidebar").map((c) => c.input),
    ).toEqual([
      { organizationId: ACME, homeProduct: "me", dashboardId: TEAM_SPEND.id },
      { organizationId: ACME, homeProduct: "llm-ops", dashboardId: AGENT_HEALTH.id },
    ]);
    expect(writesOf(calls)).toEqual([]);
  });

  /** @scenario "Removing a board I added takes it out again" */
  it("takes a board I added out of Coding agents and leaves it in LLM Ops", async () => {
    const { user } = render({
      placements: { me: { addedIds: [AGENT_HEALTH.id], removedIds: [] } },
    });
    await waitFor(async () =>
      expect(await listedIn("Coding agents")).toEqual(["Agent health", "Team spend"]),
    );

    await rowMenu(user, "Agent health");
    await user.click(screen.getByRole("menuitem", { name: /Remove from Coding agents/ }));

    await waitFor(async () => expect(await listedIn("Coding agents")).toEqual(["Team spend"]));
    expect(await listedIn("LLM Ops")).toEqual(["Agent health"]);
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
