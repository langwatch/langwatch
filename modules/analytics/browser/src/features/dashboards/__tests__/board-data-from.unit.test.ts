/**
 * A board's Data from as the browser reads it: the picker's groups and search, the header's
 * words, what a reader's widgets read, and when sharing warns.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import type { DashboardDataFromSources } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import {
  boardReadSource,
  copiedDataFrom,
  dataFromGroups,
  dataFromLabel,
  dataFromReading,
  dataFromRunProjects,
  legacyDataFrom,
  OUTSIDE_DATA_FROM,
  outsideDataFromMessage,
  outsideDataFromProjects,
  sharingWarns,
} from "../model/board-data-from.ts";

const ME = "user-me";
const COLLEAGUE = "user-colleague";

/** Fifty projects I read, "Project 01" to "Project 50", with Shop and Ops among them. */
const FIFTY = [
  { id: "shop", name: "Shop", slug: "shop" },
  { id: "ops", name: "Ops", slug: "ops" },
  { id: "workshop", name: "Workshop", slug: "workshop" },
  ...Array.from({ length: 47 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    return { id: `p${n}`, name: `Project ${n}`, slug: `p${n}` };
  }),
];
const ALL: DashboardDataFromSources = { projects: FIFTY, gateway: true, governance: true };

describe("dataFromGroups", () => {
  /** @scenario "Data from is a picker grouped by product" */
  it("groups the sources by product, in the product switcher's order", () => {
    const groups = dataFromGroups({
      sources: ALL,
      userId: ME,
      lastUsedProjectId: "ops",
      search: "",
    });

    expect(groups.map(({ label }) => label)).toEqual([
      void 0,
      "Coding agents",
      "LLM Ops",
      "Gateway",
      "Governance",
    ]);
    expect(groups.map(({ choices }) => choices.map(({ title, note }) => [title, note]))).toEqual([
      [["All your data", "Your coding agents, every project you can read, Gateway, Governance"]],
      [["Your coding agents", "Only yours. Other people's are never listed."]],
      [
        ["Ops", "Last used"],
        ["Shop", ""],
        ["Workshop", ""],
      ],
      [["Gateway traffic", "Virtual keys you can see"]],
      [["Governance", "AI tools, licences and spend"]],
    ]);
  });

  /** @scenario "Data from is a picker grouped by product" */
  it("says how many projects I read, and that typing searches them all", () => {
    const [, , llmOps] = dataFromGroups({
      sources: ALL,
      userId: ME,
      lastUsedProjectId: "ops",
      search: "",
    });

    expect(llmOps?.count).toBe("50 projects");
    expect(llmOps?.more).toBe("Type to search all 50 projects");
  });

  /** @scenario "Coding agents offers only my own, to every member" */
  it("offers my own coding agents alone, whoever I am", () => {
    const [, codingAgents] = dataFromGroups({
      sources: ALL,
      userId: ME,
      lastUsedProjectId: void 0,
      search: "",
    });

    expect(codingAgents?.choices.map(({ dataFrom }) => dataFrom)).toEqual([
      { kind: "coding-agents", userId: ME },
    ]);
  });

  /** @scenario "Gateway and Governance are offered only to a member who may open them" */
  it("has no Gateway or Governance group for a member who may open neither", () => {
    const groups = dataFromGroups({
      sources: { ...ALL, gateway: false, governance: false },
      userId: ME,
      lastUsedProjectId: void 0,
      search: "",
    });

    expect(groups.map(({ source }) => source)).toEqual(["all", "me", "llm-ops"]);
  });

  /** @scenario "Typing in Data from finds any project I read" */
  it("lists every project whose name holds the search, whatever the case", () => {
    const groups = dataFromGroups({
      sources: ALL,
      userId: ME,
      lastUsedProjectId: "ops",
      search: "SHO",
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]?.count).toBe("2 of 50");
    expect(groups[0]?.choices.map(({ title }) => title)).toEqual(["Shop", "Workshop"]);
    expect(groups[0]?.more).toBeUndefined();
  });

  /** @scenario "Typing in Data from finds any project I read" */
  it("finds a product by its own name", () => {
    const groups = dataFromGroups({
      sources: ALL,
      userId: ME,
      lastUsedProjectId: void 0,
      search: "gateway",
    });

    expect(groups.map(({ choices }) => choices.map(({ title }) => title))).toEqual([
      ["Gateway traffic"],
    ]);
  });

  /** @scenario '"All your data" is the first entry of Data from' */
  it("offers All your data first, to a member who may open no product too", () => {
    const [first] = dataFromGroups({
      sources: { ...ALL, gateway: false, governance: false },
      userId: ME,
      lastUsedProjectId: void 0,
      search: "",
    });

    expect(first?.label).toBeUndefined();
    expect(first?.choices.map(({ dataFrom, title }) => [dataFrom, title])).toEqual([
      [{ kind: "all" }, "All your data"],
    ]);
  });
});

describe("dataFromLabel", () => {
  /** @scenario "Picking a source makes the board read it" */
  it("names a project I read by its name", () => {
    const dataFrom = { kind: "project", projectId: "ops" } as const;

    expect(dataFromLabel({ dataFrom, userId: ME, projects: FIFTY })).toBe("Ops");
  });

  /** @scenario "A colleague who opens a board on my coding agents sees why it is empty" */
  it("names my coding agents mine, and another member's as its owner's", () => {
    const dataFrom = { kind: "coding-agents", userId: ME } as const;

    expect(dataFromLabel({ dataFrom, userId: ME, projects: [] })).toBe("Your coding agents");
    expect(dataFromLabel({ dataFrom, userId: COLLEAGUE, projects: [] })).toBe(
      "Its owner's coding agents",
    );
  });
});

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
    ).toEqual({ kind: "reads", reads: { projects: ["me-personal"], narrows: true } });
  });

  /** @scenario "Picking a source makes the board read it" */
  it("reads a picked project, each reader under their own permissions", () => {
    const dataFrom = { kind: "project", projectId: "ops" } as const;
    const reads = { kind: "reads", reads: { projects: ["ops"], narrows: true } };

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
      reads: { projects: ["shop", "ops", "me-personal"], narrows: true },
    });
    expect(theirs).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "colleague-personal"], narrows: true },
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
    ).toEqual({ kind: "reads", reads: { projects: ["shop"], narrows: true } });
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

  it("is named All your data, and sharing it never warns", () => {
    expect(dataFromLabel({ dataFrom, userId: ME, projects: [] })).toBe("All your data");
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
      reads: { projects: ["shop", "ops", "me-personal"], narrows: kind === "governance" },
    });
    expect(theirs).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "colleague-personal"], narrows: kind === "governance" },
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
        reads: { projects: ["me-personal"], narrows: kind !== "gateway" },
      });
    });
  },
);

describe("boardReadSource", () => {
  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("reads my projects one by one on an organization board never picked, never all", () => {
    expect(boardReadSource({ dataFrom: null, readsOrganization: true })).toEqual({ kind: "all" });
    expect(
      dataFromReading({
        dataFrom: { kind: "all" },
        userId: COLLEAGUE,
        personalProjectId: "colleague-personal",
        readableProjectIds: ["shop"],
      }),
    ).toEqual({
      kind: "reads",
      reads: { projects: ["shop", "colleague-personal"], narrows: true },
    });
  });

  /** @scenario "A Gateway or Governance board's widget reads every project I may read" */
  it("keeps a picked source, and reads as before off the organization", () => {
    const picked = { kind: "gateway" } as const;

    expect(boardReadSource({ dataFrom: picked, readsOrganization: true })).toBe(picked);
    expect(boardReadSource({ dataFrom: void 0, readsOrganization: false })).toBeUndefined();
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
  const readsShop = { projects: ["shop"], narrows: true } as const;

  it("reads the whole source for a widget naming no projects", () => {
    expect(dataFromRunProjects({ reads: readsShop, named: void 0 })).toEqual(["shop"]);
  });

  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it("reads past nothing: a widget naming a project outside reads nothing", () => {
    expect(dataFromRunProjects({ reads: readsShop, named: ["ops"] })).toBe(OUTSIDE_DATA_FROM);
  });

  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it("narrows inside All your data: a widget naming Ops reads Ops alone, others all of it", () => {
    const allMine = { projects: ["shop", "ops", "me-personal"], narrows: true } as const;

    expect(dataFromRunProjects({ reads: allMine, named: ["ops"] })).toEqual(["ops"]);
    expect(dataFromRunProjects({ reads: allMine, named: void 0 })).toEqual(allMine.projects);
  });

  /** @scenario "A Gateway or Governance Data from reads only my own projects" */
  it("narrows inside Governance, but never inside Gateway traffic", () => {
    const governance = { projects: ["shop", "ops", "me-personal"], narrows: true } as const;
    const gateway = { ...governance, narrows: false } as const;

    expect(dataFromRunProjects({ reads: governance, named: ["ops"] })).toEqual(["ops"]);
    expect(dataFromRunProjects({ reads: gateway, named: ["ops"] })).toBe(OUTSIDE_DATA_FROM);
    expect(dataFromRunProjects({ reads: gateway, named: void 0 })).toEqual(gateway.projects);
  });
});

describe("outsideDataFromProjects", () => {
  const readsShop = { projects: ["shop"], narrows: true } as const;

  it("keeps only the named projects outside the Data from, each once, in order", () => {
    expect(
      outsideDataFromProjects({ reads: readsShop, named: ["ops", "shop", "billing", "ops"] }),
    ).toEqual(["ops", "billing"]);
  });

  it("keeps every named project where the Data from does not narrow", () => {
    const gateway = { projects: ["shop"], narrows: false } as const;

    expect(outsideDataFromProjects({ reads: gateway, named: ["shop", "ops"] })).toEqual([
      "shop",
      "ops",
    ]);
  });
});

describe("outsideDataFromMessage", () => {
  const readable = [
    { id: "ops", name: "Ops" },
    { id: "billing", name: "Billing" },
    { id: "shop", name: "Shop" },
  ];
  const message = (outside: readonly string[]) =>
    outsideDataFromMessage({ outside, readable, narrows: true }).message;

  describe("when every project outside is one I can read", () => {
    /** @scenario "A widget outside Data from names the project it reads past" */
    it("names it", () => {
      expect(message(["ops"])).toBe(
        "This widget names Ops, which isn't in this board's Data from, so it reads nothing. " +
          "Edit its projects, or pick a wider Data from.",
      );
    });

    it("names several as a list", () => {
      expect(message(["ops", "billing", "shop"])).toContain(
        "names Ops, Billing and Shop, which aren't in this board's Data from",
      );
    });

    /** @scenario "A widget outside Data from names the project it reads past" */
    it("names the first three and counts the rest, keeping the whole list apart", () => {
      const said = outsideDataFromMessage({
        outside: ["ops", "billing", "shop", "search", "hidden-proj"],
        readable: [...readable, { id: "search", name: "Search" }],
        narrows: true,
      });

      expect(said.message).toContain("names Ops, Billing, Shop and 2 more, which aren't");
      expect(said.everyProject).toBe("Ops, Billing, Shop, Search and a project you can't see");
      expect(JSON.stringify(said)).not.toContain("hidden-proj");
    });

    it("keeps no separate list when every name fits", () => {
      const said = outsideDataFromMessage({
        outside: ["ops", "billing", "shop"],
        readable,
        narrows: true,
      });

      expect(said.everyProject).toBeUndefined();
    });
  });

  describe("when a project outside is one I cannot read", () => {
    /** @scenario "A widget outside Data from never names a project I can't see" */
    it("counts it as a project I can't see, and never says its id", () => {
      const said = message(["ops", "hidden-proj"]);

      expect(said).toContain("names Ops and a project you can't see, which aren't");
      expect(said).not.toContain("hidden-proj");
    });

    /** @scenario "A widget outside Data from never names a project I can't see" */
    it("counts several, alone or after the ones I read", () => {
      expect(message(["hidden-1"])).toContain("names a project you can't see, which isn't");
      expect(message(["hidden-1", "hidden-2"])).toContain(
        "names 2 projects you can't see, which aren't",
      );
    });
  });

  describe("when the Data from cannot be narrowed to projects", () => {
    /** @scenario "A widget naming projects under Gateway traffic says why it reads nothing" */
    it("says so, and names no project", () => {
      const said = outsideDataFromMessage({ outside: ["ops"], readable, narrows: false });

      expect(said.message).toBe(
        "This board's Data from can't be narrowed to projects, so a widget naming projects " +
          "reads nothing. Remove its projects, or pick another Data from.",
      );
    });
  });

  it("keeps the card's title", () => {
    expect(outsideDataFromMessage({ outside: ["ops"], readable, narrows: true }).title).toBe(
      "Outside this board's Data from",
    );
  });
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
