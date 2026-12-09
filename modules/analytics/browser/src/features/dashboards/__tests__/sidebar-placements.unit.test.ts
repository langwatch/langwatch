/**
 * Add existing and Remove from <area> (ADR-003, decision 2): which boards a Coding agents or
 * LLM Ops sidebar lists once my own placements sit on the shared home, and the Add existing
 * table's search, sort and pages.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { describe, expect, it } from "vitest";

import type { LibraryBoard } from "../model/organization-library.ts";
import { productSidebarBoards } from "../model/product-dashboards.ts";
import { addExistingPage } from "../model/sidebar-placements.ts";

const SHOP = { id: "proj-shop", slug: "shop", name: "Shop" };
const ME = "user-me";
const NONE = { addedIds: [], removedIds: [] };

const board = (overrides: Partial<LibraryBoard> & Pick<LibraryBoard, "id">): LibraryBoard => ({
  name: overrides.id,
  description: null,
  createdById: "someone",
  ownerName: null,
  scope: "ORGANIZATION",
  homeProduct: "me",
  project: SHOP,
  openProject: SHOP,
  updatedAt: "2026-11-20T10:00:00.000Z",
  ...overrides,
});

const TEAM_SPEND = board({ id: "team-spend", name: "Team spend" });
const AGENT_HEALTH = board({ id: "agent-health", name: "Agent health", homeProduct: "llm-ops" });

const listed = ({
  boards = [TEAM_SPEND, AGENT_HEALTH],
  product = "me",
  placements = NONE,
}: {
  boards?: readonly LibraryBoard[];
  product?: "me" | "llm-ops";
  placements?: { addedIds: readonly string[]; removedIds: readonly string[] };
}) =>
  productSidebarBoards({ boards, product, userId: ME, projectId: SHOP.id, placements }).map(
    ({ name }) => name,
  );

describe("a sidebar with my placements on it", () => {
  describe("given Agent health, homed in LLM Ops, added to my Coding agents", () => {
    const placements = { addedIds: [AGENT_HEALTH.id], removedIds: [] };

    /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
    it("lists it in Coding agents and still in LLM Ops, its home", () => {
      expect(listed({ placements })).toEqual(["Agent health", "Team spend"]);
      expect(listed({ product: "llm-ops" })).toEqual(["Agent health"]);
    });

    /** @scenario "Removing a board I added takes it out again" */
    it("leaves it out of Coding agents once I remove it, and keeps it in LLM Ops", () => {
      const removed = { addedIds: [], removedIds: [AGENT_HEALTH.id] };

      expect(listed({ placements: removed })).toEqual(["Team spend"]);
      expect(listed({ product: "llm-ops" })).toEqual(["Agent health"]);
    });
  });

  describe("given I removed Team spend, homed in Coding agents", () => {
    const placements = { addedIds: [], removedIds: [TEAM_SPEND.id] };

    /** @scenario "Remove from <area> takes a board out of that sidebar, for me only" */
    it("leaves it out of my Coding agents", () => {
      expect(listed({ placements })).toEqual([]);
      expect(listed({ placements: NONE })).toEqual(["Team spend"]);
    });

    /** @scenario "A removal holds until I add the board back" */
    it("keeps it out once it is renamed, or moved to Gateway and back", () => {
      const renamed = { ...TEAM_SPEND, name: "Team spend, renamed" };
      const back = { ...TEAM_SPEND, homeProduct: "me" as const };

      expect(listed({ boards: [renamed], placements })).toEqual([]);
      expect(listed({ boards: [back], placements })).toEqual([]);
    });
  });

  describe("given additions of a deleted board and of one I can no longer open", () => {
    /** @scenario "My additions and removals are stored per member, organization and area" */
    it("skips both, as the library no longer lists the one and the other opens nowhere", () => {
      const closed = board({ id: "closed", homeProduct: "llm-ops", openProject: null });
      const placements = { addedIds: ["board-deleted", closed.id], removedIds: [] };

      expect(listed({ boards: [TEAM_SPEND, closed], placements })).toEqual(["Team spend"]);
    });
  });
});

describe("the Add existing table", () => {
  const many = Array.from({ length: 23 }, (_, index) =>
    board({
      id: `board-${index}`,
      name: `Board ${String(index).padStart(2, "0")}`,
      updatedAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
    }),
  );
  const page = (options: Partial<Parameters<typeof addExistingPage>[0]> = {}) =>
    addExistingPage({ boards: many, hereIds: [], search: "", sort: void 0, page: 1, ...options });

  /** @scenario "Add existing is the full dashboards table" */
  it("pages every board, saying the range shown and the page", () => {
    const first = page();
    const last = page({ page: 3 });

    expect(first.rows).toHaveLength(10);
    expect(first.rangeLabel).toBe("1 to 10 of 23 dashboards");
    expect(first.pageLabel).toBe("Page 1 of 3");
    expect(last.rows).toHaveLength(3);
    expect(last.rangeLabel).toBe("21 to 23 of 23 dashboards");
    expect(last.pageLabel).toBe("Page 3 of 3");
  });

  /** @scenario "Add existing is the full dashboards table" */
  it("searches the whole list, not only the page shown", () => {
    const found = page({ search: "board 22" });

    expect(found.rows.map(({ board: { name } }) => name)).toEqual(["Board 22"]);
    expect(found.rangeLabel).toBe("1 to 1 of 1 dashboard");
  });

  /** @scenario "Add existing is the full dashboards table" */
  it("sorts by name and by when each changed", () => {
    const names = (sort: Parameters<typeof addExistingPage>[0]["sort"]) =>
      page({ sort }).rows.map(({ board: { name } }) => name);

    expect(names({ column: "name", direction: "desc" })[0]).toBe("Board 22");
    expect(names({ column: "updated", direction: "asc" })[0]).toBe("Board 00");
  });

  /** @scenario "Add existing is the full dashboards table" */
  it("says Already here of a board the sidebar lists", () => {
    const rows = page({ boards: [TEAM_SPEND, AGENT_HEALTH], hereIds: [TEAM_SPEND.id] }).rows;

    expect(rows.map(({ board: { name }, isHere }) => [name, isHere])).toEqual([
      ["Team spend", true],
      ["Agent health", false],
    ]);
  });

  /** @scenario "Add existing brings back a board I removed" */
  it("offers a board I removed, which the sidebar no longer lists", () => {
    const hereIds = productSidebarBoards({
      boards: [TEAM_SPEND],
      product: "me",
      userId: ME,
      projectId: SHOP.id,
      placements: { addedIds: [], removedIds: [TEAM_SPEND.id] },
    }).map(({ id }) => id);

    expect(page({ boards: [TEAM_SPEND], hereIds }).rows).toEqual([
      { board: TEAM_SPEND, isHere: false },
    ]);
  });
});
