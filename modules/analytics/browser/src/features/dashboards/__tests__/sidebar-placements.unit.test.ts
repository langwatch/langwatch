/**
 * Star on, Add existing and Remove from <area> (ADR-003, Revisions R3, R6 to R8): which boards
 * an area's sidebar lists once my own placements sit on the shared home, in which order, what
 * "Star on…" offers and ticks, and the Add existing table's search, sort, pages and project.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { describe, expect, it } from "vitest";

import type { LibraryBoard } from "../model/organization-library.ts";
import { nextSidebarOrder, productSidebarBoards } from "../model/product-dashboards.ts";
import {
  addExistingPage,
  isOnSidebar,
  placedOnSidebar,
  placementsOn,
  sidebarLabel,
  starOnAreas,
  starredOnProjectIds,
  starredOnProjects,
  withPlacementsOn,
} from "../model/sidebar-placements.ts";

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
  product?: "me" | "llm-ops" | "dashboards";
  placements?: { addedIds: readonly string[]; removedIds: readonly string[] };
}) =>
  productSidebarBoards({ boards, product, userId: ME, projectId: SHOP.id, placements }).map(
    ({ name }) => name,
  );

describe("a sidebar with my placements on it", () => {
  describe("given Agent health, homed in LLM Ops, added to my Coding agents", () => {
    const placements = { addedIds: [AGENT_HEALTH.id], removedIds: [] };

    /** @scenario "Adding existing boards lists them in that sidebar, for me only" */
    it("lists it in Coding agents after the boards homed there, and still in LLM Ops", () => {
      expect(listed({ placements })).toEqual(["Team spend", "Agent health"]);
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

describe("the order of an area's sidebar", () => {
  const gateway = (id: string, name: string) => board({ id, name, homeProduct: "gateway" });
  const answerQuality = gateway("answer-quality", "Answer quality");
  const agentHealth = gateway("agent-health", "Agent health");
  const teamSpend = gateway("team-spend", "Team spend");
  const homed = board({ id: "zeta", name: "Zeta" });
  const stars = [answerQuality.id, agentHealth.id, teamSpend.id];
  const inCodingAgents = (order: readonly string[] = [], addedIds = stars) =>
    productSidebarBoards({
      boards: [teamSpend, homed, agentHealth, answerQuality],
      product: "me",
      userId: ME,
      projectId: SHOP.id,
      order,
      placements: { addedIds, removedIds: [] },
    }).map(({ name }) => name);

  /** @scenario "Starred boards list oldest star first, and I can drag them" */
  it("lists the homed board, then my stars oldest first, whatever their names", () => {
    expect(inCodingAgents()).toEqual(["Zeta", "Answer quality", "Agent health", "Team spend"]);
  });

  /** @scenario "Starred boards list oldest star first, and I can drag them" */
  it("lists Team spend first once dragged above Answer quality", () => {
    const shown = ["zeta", "team-spend", "answer-quality", "agent-health"];
    const order = nextSidebarOrder({ stored: [], shown });

    expect(inCodingAgents(order)).toEqual(["Zeta", "Team spend", "Answer quality", "Agent health"]);
  });

  /** @scenario "Starred boards list oldest star first, and I can drag them" */
  it("lists a board I star later after the others, after a drag too", () => {
    const later = gateway("later", "Aardvark");
    const order = ["zeta", "team-spend", "answer-quality", "agent-health"];
    const addedIds = placedOnSidebar({
      placements: { addedIds: stars, removedIds: [] },
      dashboardIds: [later.id],
      placement: "added",
    }).addedIds;
    const names = productSidebarBoards({
      boards: [later, teamSpend, homed, agentHealth, answerQuality],
      product: "me",
      userId: ME,
      projectId: SHOP.id,
      order,
      placements: { addedIds, removedIds: [] },
    }).map(({ name }) => name);

    expect(names).toEqual(["Zeta", "Team spend", "Answer quality", "Agent health", "Aardvark"]);
  });

  /** @scenario "Starred boards list oldest star first, and I can drag them" */
  it("lists the Dashboards stars oldest first, and a star the read has not answered last", () => {
    const starred = (item: LibraryBoard) => ({ ...item, isStarred: true });
    const names = productSidebarBoards({
      boards: [starred(teamSpend), starred(agentHealth), starred(answerQuality), homed],
      product: "dashboards",
      userId: ME,
      projectId: SHOP.id,
      placements: { addedIds: [agentHealth.id, answerQuality.id], removedIds: [] },
    }).map(({ name }) => name);

    expect(names).toEqual(["Agent health", "Answer quality", "Team spend"]);
  });
});

describe("My dashboard in my sidebar", () => {
  const mine = board({
    id: "mine",
    name: "My dashboard",
    createdById: ME,
    myDashboardOfUserId: ME,
    homeProduct: "llm-ops",
    scope: "PRIVATE",
  });
  const inShop = (placements: { addedIds: string[]; removedIds: string[] }) =>
    productSidebarBoards({
      boards: [mine, AGENT_HEALTH],
      product: "llm-ops",
      userId: ME,
      projectId: SHOP.id,
      placements,
    }).map(({ name }) => name);

  /** @scenario "I can remove My dashboard from my sidebar like any other board" */
  it("leaves my sidebar once removed, and comes back once added", () => {
    expect(inShop({ addedIds: [], removedIds: [] })).toEqual(["My dashboard", "Agent health"]);
    expect(inShop({ addedIds: [], removedIds: [mine.id] })).toEqual(["Agent health"]);
    expect(inShop({ addedIds: [mine.id], removedIds: [] })).toEqual([
      "My dashboard",
      "Agent health",
    ]);
  });
});

describe('"Star on…"', () => {
  const OPS = { id: "proj-ops", slug: "ops", name: "Ops" };
  const BILLING = { id: "proj-billing", slug: "billing", name: "Billing" };
  const PERSONAL = { id: "proj-mine", slug: "mine", name: "Personal Workspace" };
  const THEIRS = { id: "proj-theirs", slug: "theirs", name: "Their Workspace" };
  const isPersonal = (projectId: string) => projectId === PERSONAL.id || projectId === THEIRS.id;
  const areas = ({
    mayOpen = () => true,
    onBoard = AGENT_HEALTH,
    inView,
    starredOn = [],
  }: {
    mayOpen?: (area: "gateway" | "governance") => boolean;
    onBoard?: LibraryBoard;
    inView?: typeof SHOP;
    starredOn?: readonly (typeof SHOP)[];
  } = {}) =>
    starOnAreas({ board: onBoard, inView, starredOn, isPersonal, mayOpen }).map(
      ({ label }) => label,
    );

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("lists the products, the board's project, the one in view and any it is on", () => {
    expect(areas({ inView: OPS, starredOn: [BILLING] })).toEqual([
      "Dashboards",
      "Coding agents",
      "Governance",
      "Gateway",
      "Billing",
      "Ops",
      "Shop",
    ]);
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("lists each project once", () => {
    expect(areas({ inView: SHOP, starredOn: [SHOP] })).toEqual([
      "Dashboards",
      "Coding agents",
      "Governance",
      "Gateway",
      "Shop",
    ]);
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("never lists a personal project, mine or another member's", () => {
    const inMine = board({ id: "x", project: PERSONAL, openProject: PERSONAL });
    expect(areas({ onBoard: inMine, inView: PERSONAL, starredOn: [THEIRS] })).toEqual([
      "Dashboards",
      "Coding agents",
      "Governance",
      "Gateway",
    ]);
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("offers Gateway and Governance only where I may open them", () => {
    expect(areas({ mayOpen: (area) => area === "gateway" })).toEqual([
      "Dashboards",
      "Coding agents",
      "Gateway",
      "Shop",
    ]);
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("ticks an area where the board is in my sidebar: its home less a removal, or an addition", () => {
    type Placing = Parameters<typeof isOnSidebar>[0];
    const on = (sidebar: Placing["sidebar"], placements: Placing["placements"] = NONE) =>
      isOnSidebar({ board: AGENT_HEALTH, sidebar, placements, userId: ME });
    const shop = { area: "llm-ops", projectId: SHOP.id } as const;

    expect(on(shop)).toBe(true);
    expect(on(shop, { addedIds: [], removedIds: [AGENT_HEALTH.id] })).toBe(false);
    expect(on({ area: "me" })).toBe(false);
    expect(on({ area: "me" }, { addedIds: [AGENT_HEALTH.id], removedIds: [] })).toBe(true);
    expect(on({ area: "dashboards" })).toBe(false);
    expect(
      isOnSidebar({
        board: { ...AGENT_HEALTH, isStarred: true },
        sidebar: { area: "dashboards" },
        placements: NONE,
        userId: ME,
      }),
    ).toBe(true);
  });

  /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
  it("keeps each project's placements apart from another's and from Coding agents", () => {
    const shop = { area: "llm-ops", projectId: SHOP.id } as const;
    const ops = { area: "llm-ops", projectId: OPS.id } as const;
    const all = withPlacementsOn({
      all: { sidebars: [] },
      sidebar: shop,
      next: { addedIds: ["a"], removedIds: [] },
    });

    expect(placementsOn({ all, sidebar: shop })).toEqual({ addedIds: ["a"], removedIds: [] });
    expect(placementsOn({ all, sidebar: ops })).toEqual(NONE);
    expect(placementsOn({ all, sidebar: { area: "me" } })).toEqual(NONE);
    expect(sidebarLabel({ sidebar: shop, projectName: "Shop" })).toBe("Shop");
    expect(sidebarLabel({ sidebar: { area: "me" }, projectName: "Shop" })).toBe("Coding agents");
  });

  describe("given my placements, when it names the projects I starred a board on", () => {
    // The graph says more about a project than "Star on…" needs.
    const inGraph = { ...BILLING, apiKeyCount: 2 };
    const graph = [{ teams: [{ isPersonal: false, projects: [SHOP, inGraph] }] }];
    const starredOn = (
      sidebar: Parameters<typeof placementsOn>[0]["sidebar"],
      addedIds = [TEAM_SPEND.id],
    ) =>
      starredOnProjects({
        ids: starredOnProjectIds({
          boardId: TEAM_SPEND.id,
          all: { sidebars: [{ sidebar, addedIds, removedIds: [] }] },
        }),
        graph,
      });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("adds no project for a placement outside LLM Ops", () => {
      expect(starredOn({ area: "me" })).toEqual([]);
      expect(starredOn({ area: "gateway" })).toEqual([]);
    });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("leaves out a project whose sidebar I added other boards to only", () => {
      expect(starredOn({ area: "llm-ops", projectId: BILLING.id }, [AGENT_HEALTH.id])).toEqual([]);
    });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("leaves out a project the scope graph does not name", () => {
      expect(starredOn({ area: "llm-ops", projectId: OPS.id })).toEqual([]);
    });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("names a project the scope graph holds by its id, slug and name", () => {
      expect(starredOn({ area: "llm-ops", projectId: BILLING.id })).toEqual([BILLING]);
    });

    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it("drops a project kept since the menu opened once the scope graph stops naming it", () => {
      const kept = [BILLING.id, SHOP.id];
      const lostShop = [{ teams: [{ isPersonal: false, projects: [inGraph] }] }];

      expect(starredOnProjects({ ids: kept, graph })).toEqual([BILLING, SHOP]);
      expect(starredOnProjects({ ids: kept, graph: lostShop })).toEqual([BILLING]);
    });
  });
});

describe("Add existing in a project", () => {
  const OPS = { id: "proj-ops", slug: "ops", name: "Ops" };

  /** @scenario "Add existing is the full dashboards table" */
  it("lists and searches only that project's boards", () => {
    const boards = [
      TEAM_SPEND,
      AGENT_HEALTH,
      board({ id: "ops-board", name: "Ops board", project: OPS }),
    ];
    const view = addExistingPage({
      boards,
      hereIds: [],
      search: "",
      sort: void 0,
      page: 1,
      onlyProjectId: OPS.id,
    });
    const searched = addExistingPage({
      boards,
      hereIds: [],
      search: "team",
      sort: void 0,
      page: 1,
      onlyProjectId: OPS.id,
    });

    expect(view.rows.map(({ board: { name } }) => name)).toEqual(["Ops board"]);
    expect(view.rangeLabel).toBe("1 to 1 of 1 dashboard");
    expect(searched.rows).toEqual([]);
  });
});

describe("Add existing in Dashboards", () => {
  /** @scenario "Add existing is the full dashboards table" */
  it("leaves out a board in no project I read, which the server would refuse", () => {
    const unread = board({ id: "unread", name: "Unread spend", project: null });
    const view = (onlyInAProject: boolean) =>
      addExistingPage({
        boards: [TEAM_SPEND, unread],
        hereIds: [],
        search: "",
        sort: void 0,
        page: 1,
        onlyInAProject,
      }).rows.map(({ board: { name } }) => name);

    expect(view(true)).toEqual(["Team spend"]);
    expect(view(false)).toEqual(expect.arrayContaining(["Team spend", "Unread spend"]));
  });
});
