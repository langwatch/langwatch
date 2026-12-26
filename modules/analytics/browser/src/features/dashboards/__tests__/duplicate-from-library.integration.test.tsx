/**
 * @vitest-environment jsdom
 * What a copy made from the organization's Dashboards library reads, and the product it keeps.
 * @see modules/dashboard/specs/dashboards-v4.feature
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardProduct, DashboardScope } from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  IN_VIEW,
  inputsTo,
  type LibraryAnswers,
  PERSONAL,
  renderLibrary,
  row,
  SHOP,
} from "./dashboards-library.test-helpers.tsx";

afterEach(() => {
  toaster.remove();
});

type BoardState = { scope: DashboardScope; homeProduct: DashboardProduct };

/** Duplicates a board whose Data from was never picked into the project in view. */
async function duplicateUnpicked({
  project,
  listed,
  stored = listed,
  answers = {},
}: {
  project: typeof SHOP;
  /** The board as the library last read it. */
  listed: BoardState;
  /** The board as the server holds it now. */
  stored?: BoardState;
  answers?: LibraryAnswers;
}) {
  const { host, calls, user } = renderLibrary({
    listed: [row({ id: "board-1", name: "Latency", project, createdById: "user-1", ...listed })],
    answers: {
      "boards.getById": { ...stored, projectId: project.id, dataFrom: null },
      ...answers,
    },
  });
  await user.click(await screen.findByRole("button", { name: "Actions for Latency" }));
  // "Duplicate to edit" where the member may not edit the board itself.
  await user.click(await screen.findByRole("menuitem", { name: /^Duplicate/ }));
  await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
  return calls;
}

const QUERY = { name: "main", sql: "SELECT 1" };

/** A stored widget, whose one query names these projects, or none. */
const widget = ({ id, projects }: { id: string; projects?: string[] }) => ({
  id,
  dashboardId: "board-1",
  name: id,
  graph: {
    version: 1,
    code: "export default () => null;",
    queries: [{ ...QUERY, ...(projects ? { projects } : {}) }],
  },
  gridColumn: 0,
  gridRow: 0,
  colSpan: 4,
  rowSpan: 3,
});

const COPY = { projectId: IN_VIEW.id, name: "Latency copy" };

describe("duplicating a board from the library", () => {
  describe("given a board never picked, shown in another project than the copy's", () => {
    /** @scenario "A copy stored in another project reads what its board showed" */
    it.each(["PRIVATE", "PROJECT", "ORGANIZATION"] as const)(
      "sets the copy of a %s board to the project the board was shown in",
      async (scope) => {
        const listed = { scope, homeProduct: "llm-ops" } as const;
        const calls = await duplicateUnpicked({ project: SHOP, listed });

        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          { ...COPY, scope: "PRIVATE", dataFrom: { kind: "project", projectId: SHOP.id } },
        ]);
      },
    );

    /** @scenario "A copy stored in another project reads what its board showed" */
    it("sets the copy of a board in my personal project to my own coding agents", async () => {
      const listed = { scope: "PRIVATE", homeProduct: "llm-ops" } as const;
      const calls = await duplicateUnpicked({ project: PERSONAL, listed });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          ...COPY,
          scope: "PRIVATE",
          dataFrom: { kind: "coding-agents", userId: "user-1" },
        },
      ]);
    });

    /** @scenario "A copy stored in another project reads what its board showed" */
    it("sets none on the copy of a Gateway board, which reads all my projects", async () => {
      const listed = { scope: "ORGANIZATION", homeProduct: "gateway" } as const;
      const calls = await duplicateUnpicked({ project: SHOP, listed });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { ...COPY, scope: "PRIVATE", homeProduct: "gateway" },
      ]);
    });

    /** @scenario "A copy stored in another project reads what its board showed" */
    it("names each widget's project where one names another, and sets none", async () => {
      const calls = await duplicateUnpicked({
        project: SHOP,
        listed: { scope: "PROJECT", homeProduct: "llm-ops" },
        answers: {
          "dashboardWidgets.list": [
            widget({ id: "names-ops", projects: ["ops"] }),
            widget({ id: "names-none" }),
          ],
          "dashboardWidgets.create": { id: "copy-widget" },
        },
      });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([{ ...COPY, scope: "PRIVATE" }]);
      expect(inputsTo(calls, "dashboardWidgets.create")).toEqual([
        expect.objectContaining({
          name: "names-ops",
          queries: [{ ...QUERY, projects: ["ops"] }],
        }),
        expect.objectContaining({
          name: "names-none",
          queries: [{ ...QUERY, projects: [SHOP.id] }],
        }),
      ]);
    });
  });

  describe("given a board with no product, stored in another project than the copy's", () => {
    /** @scenario "A copy stored in another project reads what its board showed" */
    it("keeps no product, and names the storing project where a widget names none", async () => {
      const calls = await duplicateUnpicked({
        project: SHOP,
        listed: { scope: "PRIVATE", homeProduct: null },
        answers: {
          "dashboardWidgets.list": [widget({ id: "names-none" })],
          "dashboardWidgets.create": { id: "copy-widget" },
        },
      });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { ...COPY, scope: "PRIVATE", homeProduct: null },
      ]);
      expect(inputsTo(calls, "dashboardWidgets.create")).toEqual([
        expect.objectContaining({ queries: [{ ...QUERY, projects: [SHOP.id] }] }),
      ]);
    });
  });

  describe("given a board that moved to another product after the library listed it", () => {
    /** @scenario "A copy from the library keeps the board's product and scope" */
    it("keeps the product and scope the server holds, not the listed ones", async () => {
      const calls = await duplicateUnpicked({
        project: IN_VIEW,
        listed: { scope: "ORGANIZATION", homeProduct: "gateway" },
        stored: { scope: "PROJECT", homeProduct: "llm-ops" },
      });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([{ ...COPY, scope: "PROJECT" }]);
    });
  });
});

describe("duplicating a Coding agents board from the library, with a team's project in view", () => {
  /** Duplicates my "Latency" of Coding agents, which already has a copy where it is stored. */
  async function duplicateAgents({
    project = PERSONAL,
    storeProjects = [IN_VIEW, PERSONAL],
    answers = {},
  }: {
    project?: typeof SHOP;
    storeProjects?: readonly (typeof SHOP)[];
    answers?: LibraryAnswers;
  } = {}) {
    const mine = { scope: "PRIVATE", homeProduct: "me", createdById: "user-1" } as const;
    const { host, calls, user } = renderLibrary({
      listed: [
        row({ id: "board-1", name: "Latency", project, ...mine }),
        row({ id: "board-2", name: "Latency copy", project: PERSONAL, ...mine }),
      ],
      storeProjects,
      answers,
    });
    await user.click(await screen.findByRole("button", { name: "Actions for Latency" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Duplicate/ }));
    return { host, calls };
  }

  /** @scenario "A copy of a Coding agents dashboard is kept in my personal project" */
  it("keeps the copy in my personal project, numbered past the names there", async () => {
    const { host, calls } = await duplicateAgents();

    await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
    expect(inputsTo(calls, "boards.createAtScope")).toEqual([
      { projectId: PERSONAL.id, name: "Latency copy 2", scope: "PRIVATE", homeProduct: "me" },
    ]);
  });

  /** @scenario "A copy of a Coding agents dashboard is kept in my personal project" */
  it("moves the copy of one a team's project stores there too, on the same data", async () => {
    const dataFrom = { kind: "coding-agents", userId: "user-1" };
    const stored = { scope: "PRIVATE", homeProduct: "me", projectId: IN_VIEW.id, dataFrom };
    const { host, calls } = await duplicateAgents({
      project: IN_VIEW,
      answers: { "boards.getById": stored },
    });

    await waitFor(() => expect(host.navigations).toHaveLength(1));
    expect(inputsTo(calls, "boards.createAtScope")).toEqual([
      expect.objectContaining({ projectId: PERSONAL.id, homeProduct: "me", dataFrom }),
    ]);
  });

  const unkept: { when: string; given: Parameters<typeof duplicateAgents>[0]; says: string }[] = [
    {
      when: "it can't be read",
      given: { answers: { "organization.getScopeGraph": new UiProcedureRefusal("unknown", 500) } },
      says: "Couldn't load your personal project",
    },
    {
      when: "I have none I can create in",
      given: { storeProjects: [IN_VIEW] },
      says: "You have no personal project to keep this in",
    },
  ];

  /** @scenario "A copy of a Coding agents dashboard is kept in my personal project" */
  it.each(unkept)("makes nothing and says why when $when", async ({ given, says }) => {
    const { host, calls } = await duplicateAgents(given);

    expect(await screen.findByText(says)).toBeVisible();
    expect(inputsTo(calls, "boards.createAtScope")).toEqual([]);
    expect(host.navigations).toEqual([]);
  });
});
