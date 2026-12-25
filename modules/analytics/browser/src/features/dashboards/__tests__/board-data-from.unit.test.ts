/**
 * What a board's widgets read where they name no project, for this reader, where a new widget
 * reads, and when sharing warns.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */
import type { DashboardDataFrom, DashboardProduct } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import {
  boardReadSource,
  copiedDataFrom,
  dataFromReading,
  dataFromRunProjects,
  legacyDataFrom,
  newWidgetProject,
  sharingWarns,
} from "../model/board-data-from.ts";

const ME = "user-me";
const COLLEAGUE = "user-colleague";

describe("dataFromReading", () => {
  /** @scenario "A colleague who opens a board on my coding agents sees why it is empty" */
  it("reads nothing of another member's coding agents", () => {
    expect(
      dataFromReading({
        dataFrom: { kind: "coding-agents", userId: ME },
        userId: COLLEAGUE,
        personalProjectId: "colleague-personal",
      }),
    ).toEqual({ kind: "unreadable" });
  });

  it("reads my coding agents in my own personal project", () => {
    expect(
      dataFromReading({
        dataFrom: { kind: "coding-agents", userId: ME },
        userId: ME,
        personalProjectId: "me-personal",
      }),
    ).toEqual({ kind: "reads", reads: { projects: ["me-personal"], isEverything: false } });
  });

  /** @scenario "Picking a source makes the board read it" */
  it("reads a picked project, each reader under their own permissions", () => {
    const dataFrom = { kind: "project", projectId: "ops" } as const;
    const reads = { kind: "reads", reads: { projects: ["ops"], isEverything: false } };

    expect(dataFromReading({ dataFrom, userId: ME, personalProjectId: null })).toEqual(reads);
    expect(dataFromReading({ dataFrom, userId: COLLEAGUE, personalProjectId: null })).toEqual(
      reads,
    );
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("reads nothing of a combined project, and names it", () => {
    expect(
      dataFromReading({
        dataFrom: { kind: "project", projectId: "combined" },
        aggregateName: "All shops",
        userId: ME,
        personalProjectId: null,
      }),
    ).toEqual({ kind: "aggregate", name: "All shops" });
  });
});

describe("dataFromReading of All your data", () => {
  const dataFrom = { kind: "all" } as const;

  /** @scenario 'A shared board reading "All your data" shows each reader their own data' */
  it("reads each reader's own projects and personal project, never the board owner's", () => {
    const mine = dataFromReading({
      dataFrom,
      userId: ME,
      personalProjectId: "me-personal",
      readableProjectIds: ["shop", "ops"],
    });
    const theirs = dataFromReading({
      dataFrom,
      userId: COLLEAGUE,
      personalProjectId: "colleague-personal",
      readableProjectIds: ["shop"],
    });

    expect(mine).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "ops", "me-personal"], isEverything: true },
    });
    expect(theirs).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "colleague-personal"], isEverything: true },
    });
  });

  it("reads the projects alone for a reader with no coding agents yet", () => {
    expect(
      dataFromReading({
        dataFrom,
        userId: ME,
        personalProjectId: null,
        readableProjectIds: ["shop"],
      }),
    ).toEqual({ kind: "reads", reads: { projects: ["shop"], isEverything: true } });
  });

  it("fails closed: reads nothing while unknown, and nothing when a read failed", () => {
    const known = { dataFrom, userId: ME, personalProjectId: "me-personal" } as const;

    expect(dataFromReading({ ...known, readableProjectIds: void 0 })).toEqual({
      kind: "waiting",
    });
    expect(dataFromReading({ ...known, readableProjectIds: ["shop"], hasFailed: true })).toEqual({
      kind: "failed",
    });
  });

  it("never warns before it is shared: each reader reads their own", () => {
    expect(sharingWarns({ dataFrom, userId: ME, to: "ORGANIZATION" })).toBe(false);
  });
});

describe.each(["gateway", "governance"] as const)("dataFromReading of %s", (kind) => {
  const dataFrom = { kind } as const;

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it("names each reader's own projects and personal project, never a colleague's", () => {
    const mine = dataFromReading({
      dataFrom,
      userId: ME,
      personalProjectId: "me-personal",
      readableProjectIds: ["shop", "ops"],
    });
    const theirs = dataFromReading({
      dataFrom,
      userId: COLLEAGUE,
      personalProjectId: "colleague-personal",
      readableProjectIds: ["shop"],
    });

    expect(mine).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "ops", "me-personal"], isEverything: true },
    });
    expect(theirs).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "colleague-personal"], isEverything: true },
    });
    expect(JSON.stringify(theirs)).not.toContain("me-personal");
  });

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it("fails closed: reads nothing while unknown, and nothing when a read failed", () => {
    const known = { dataFrom, userId: ME, personalProjectId: "me-personal" } as const;

    expect(dataFromReading({ ...known, readableProjectIds: void 0 })).toEqual({
      kind: "waiting",
    });
    expect(dataFromReading({ ...known, readableProjectIds: ["shop"], hasFailed: true })).toEqual({
      kind: "failed",
    });
  });
});

describe.each(["all", "gateway", "governance"] as const)(
  "dataFromReading of %s for a reader with no project",
  (kind) => {
    /** @scenario "A board reading my projects says so when I can read none" */
    it("runs nothing, rather than a run naming no project", () => {
      expect(
        dataFromReading({
          dataFrom: { kind },
          userId: ME,
          personalProjectId: null,
          readableProjectIds: [],
        }),
      ).toEqual({ kind: "no-readable-data" });
    });

    it("reads my personal project alone where I read no shared one", () => {
      expect(
        dataFromReading({
          dataFrom: { kind },
          userId: ME,
          personalProjectId: "me-personal",
          readableProjectIds: [],
        }),
      ).toEqual({
        kind: "reads",
        reads: { projects: ["me-personal"], isEverything: true },
      });
    });
  },
);

/** A board as {@link boardReadSource} and {@link newWidgetProject} read it. */
const board = (over: { dataFrom?: DashboardDataFrom | null; homeProduct?: DashboardProduct }) => ({
  homeProduct: "llm-ops" as const,
  projectId: "store",
  ...over,
});

describe("boardReadSource", () => {
  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("reads my projects one by one on an organization board never picked, never all", () => {
    expect(
      boardReadSource({ board: board({ homeProduct: "gateway" }), readsOrganization: true }),
    ).toEqual({ kind: "all" });
  });

  /** @scenario "A Data from saved before it left the screen is still read" */
  it("keeps the source saved with the board, and reads as before where none was", () => {
    const saved = { kind: "project", projectId: "docs-helper" } as const;

    for (const homeProduct of ["llm-ops", "gateway", null] as const) {
      expect(
        boardReadSource({
          board: board({ dataFrom: saved, homeProduct }),
          readsOrganization: homeProduct === "gateway",
        }),
      ).toBe(saved);
    }
    expect(boardReadSource({ board: board({}), readsOrganization: false })).toBeUndefined();
    expect(
      boardReadSource({ board: board({ dataFrom: null }), readsOrganization: false }),
    ).toBeUndefined();
  });

  it("reads the storing project on a board with no product, whatever project is in view", () => {
    expect(
      boardReadSource({ board: board({ homeProduct: null }), readsOrganization: false }),
    ).toEqual({ kind: "project", projectId: "store" });
  });
});

describe("copiedDataFrom", () => {
  /** @scenario "A copy of a board keeps its Data from" */
  it("switches another member's coding agents to the copier's own", () => {
    const theirs = { kind: "coding-agents", userId: COLLEAGUE } as const;

    expect(copiedDataFrom({ dataFrom: theirs, userId: ME })).toEqual({
      dataFrom: { kind: "coding-agents", userId: ME },
      isSwitched: true,
    });
  });

  /** @scenario "A copy of a board keeps its Data from" */
  it.each([
    ["my own coding agents", { kind: "coding-agents", userId: ME } as const],
    ["a project", { kind: "project", projectId: "ops" } as const],
    ["none picked", void 0],
  ])("keeps %s as it is", (_source, dataFrom) => {
    expect(copiedDataFrom({ dataFrom, userId: ME })).toEqual({ dataFrom, isSwitched: false });
  });
});

describe("dataFromRunProjects", () => {
  const readsShop = { projects: ["shop"], isEverything: false } as const;

  /** @scenario "A Data from saved before it left the screen is still read" */
  it("reads the whole saved source for a widget naming no projects", () => {
    expect(dataFromRunProjects({ reads: readsShop, named: void 0 })).toEqual(["shop"]);
    expect(dataFromRunProjects({ reads: void 0, named: void 0 })).toBeUndefined();
  });

  /** @scenario "A widget reads the projects it names, whatever was saved with the dashboard" */
  it("reads what the widget names, inside the saved source or not", () => {
    const allMine = { projects: ["shop", "ops"], isEverything: true } as const;

    expect(dataFromRunProjects({ reads: readsShop, named: ["ops"] })).toEqual(["ops"]);
    expect(dataFromRunProjects({ reads: allMine, named: ["ops"] })).toEqual(["ops"]);
    expect(dataFromRunProjects({ reads: void 0, named: ["ops"] })).toEqual(["ops"]);
  });
});

describe("newWidgetProject", () => {
  /** What a widget added from "Support bot" names, on a source I can use unless told otherwise. */
  const added = ({
    isSourceRefused = false,
    ...over
  }: Parameters<typeof board>[0] & { isSourceRefused?: boolean }) =>
    newWidgetProject({ board: board(over), isSourceRefused, inViewId: "support-bot" });

  /** @scenario "A widget from the catalogue or Langy reads the project I am in" */
  it("leaves it to the board's project, and names it only past a saved source", () => {
    const dataFrom = { kind: "project", projectId: "docs-helper" } as const;

    expect(added({})).toBeUndefined();
    expect(added({ dataFrom })).toEqual({ projectId: "support-bot" });
  });

  /** @scenario "A new widget on a Coding agents dashboard reads coding agents" */
  it("leaves it to the coding agents a Coding agents board was saved with", () => {
    const agents = { kind: "coding-agents", userId: ME } as const;
    const onProject = { kind: "project", projectId: "docs-helper" } as const;

    expect(added({ homeProduct: "me", dataFrom: agents })).toBeUndefined();
    expect(added({ homeProduct: "me", dataFrom: onProject })).toEqual({ projectId: "support-bot" });
    expect(added({ homeProduct: "llm-ops", dataFrom: agents })).toEqual({
      projectId: "support-bot",
    });
  });

  /** @scenario "With no product, I pick the project before adding a widget" */
  it("asks on a board with no product, even with a project in view", () => {
    const noProduct = { board: board({ homeProduct: null }), isSourceRefused: false };

    expect(newWidgetProject({ ...noProduct, inViewId: void 0 })).toBe("pick");
    expect(newWidgetProject({ ...noProduct, inViewId: "shop" })).toBe("pick");
  });

  /** @scenario "With saved data I can't use, I pick the project before adding a widget" */
  it.each(["me", "llm-ops", "gateway"] as const)(
    "asks on a %s board whose saved source I can't use, never naming the project in view",
    (homeProduct) => {
      const dataFrom = { kind: "coding-agents", userId: COLLEAGUE } as const;

      expect(added({ homeProduct, dataFrom, isSourceRefused: true })).toBe("pick");
    },
  );
});

describe("sharingWarns", () => {
  /** @scenario "Sharing a board that reads my coding agents warns first" */
  it("warns before sharing a board that reads my own coding agents", () => {
    const dataFrom = { kind: "coding-agents", userId: ME } as const;

    expect(sharingWarns({ dataFrom, userId: ME, to: "ORGANIZATION" })).toBe(true);
    expect(sharingWarns({ dataFrom, userId: ME, to: "PRIVATE" })).toBe(false);
  });

  /** @scenario "Sharing a board whose data others can read does not warn" */
  it("does not warn for data others can read, or a board never picked", () => {
    expect(
      sharingWarns({
        dataFrom: { kind: "project", projectId: "shop" },
        userId: ME,
        to: "ORGANIZATION",
      }),
    ).toBe(false);
    expect(sharingWarns({ dataFrom: null, userId: ME, to: "ORGANIZATION" })).toBe(false);
  });
});

describe("legacyDataFrom", () => {
  /** @scenario "A board stored before Data from could be picked reads as before" */
  it("ticks what a board never picked reads: the project in view, or none org-wide", () => {
    const at = { projectId: "shop", boardProjectId: "shop", personalProjectId: null, userId: ME };

    expect(legacyDataFrom({ homeProduct: "llm-ops", ...at })).toEqual({
      kind: "project",
      projectId: "shop",
    });
    expect(legacyDataFrom({ homeProduct: "gateway", ...at })).toBeUndefined();
    expect(legacyDataFrom({ homeProduct: "governance", ...at })).toBeUndefined();
  });

  /** @scenario "A board stored before Data from could be picked reads as before" */
  it("reads a Coding agents board in my personal project as my coding agents, anywhere", () => {
    const mine = { boardProjectId: "me-personal", personalProjectId: "me-personal", userId: ME };

    expect(legacyDataFrom({ homeProduct: "me", projectId: "me-personal", ...mine })).toEqual({
      kind: "coding-agents",
      userId: ME,
    });
    expect(legacyDataFrom({ homeProduct: "me", projectId: void 0, ...mine })).toEqual({
      kind: "coding-agents",
      userId: ME,
    });
    expect(
      legacyDataFrom({ homeProduct: "me", projectId: "shop", ...mine, boardProjectId: "shop" }),
    ).toEqual({ kind: "project", projectId: "shop" });
  });
});
