/**
 * A board's Data from as the browser reads it: the picker's groups and search, the header's
 * words, what a reader's widgets read, and when sharing warns.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */
import type { DashboardDataFromSources } from "@langwatch/dashboard-contract";
import { describe, expect, it } from "vitest";

import {
  dataFromGroups,
  dataFromLabel,
  dataFromReading,
  dataFromRunProjects,
  legacyDataFrom,
  OUTSIDE_DATA_FROM,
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
      "Coding agents",
      "LLM Ops",
      "Gateway",
      "Governance",
    ]);
    expect(groups.map(({ choices }) => choices.map(({ title, note }) => [title, note]))).toEqual([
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
    const [, llmOps] = dataFromGroups({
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
    const [codingAgents] = dataFromGroups({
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

    expect(groups.map(({ product }) => product)).toEqual(["me", "llm-ops"]);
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
});

describe("dataFromRunProjects", () => {
  const readsShop = { projects: ["shop"], narrows: true } as const;

  it("reads the whole source for a widget naming no projects", () => {
    expect(dataFromRunProjects({ reads: readsShop, named: void 0 })).toEqual(["shop"]);
  });

  it("reads past nothing: a widget naming a project outside reads nothing", () => {
    expect(dataFromRunProjects({ reads: readsShop, named: ["ops"] })).toBe(OUTSIDE_DATA_FROM);
  });

  it("narrows inside a source that reads every project, but never inside Gateway traffic", () => {
    const everything = { projects: "all", narrows: true } as const;
    const gateway = { projects: "all", narrows: false } as const;

    expect(dataFromRunProjects({ reads: everything, named: ["ops"] })).toEqual(["ops"]);
    expect(dataFromRunProjects({ reads: gateway, named: ["ops"] })).toBe(OUTSIDE_DATA_FROM);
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
    const at = { projectId: "shop", personalProjectId: null, userId: ME };

    expect(legacyDataFrom({ homeProduct: "llm-ops", ...at })).toEqual({
      kind: "project",
      projectId: "shop",
    });
    expect(legacyDataFrom({ homeProduct: "gateway", ...at })).toBeUndefined();
    expect(legacyDataFrom({ homeProduct: "governance", ...at })).toBeUndefined();
  });
});
