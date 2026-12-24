/**
 * @vitest-environment jsdom
 * What a copy made from the organization's Dashboards library reads, and the product it keeps.
 * @see modules/dashboard/specs/dashboards-v4.feature
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { DashboardHomeProduct, DashboardScope } from "@langwatch/dashboard-contract";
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

type BoardState = { scope: DashboardScope; homeProduct: DashboardHomeProduct };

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
      const listed = { scope: "PRIVATE", homeProduct: "me" } as const;
      const calls = await duplicateUnpicked({ project: PERSONAL, listed });

      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          ...COPY,
          scope: "PRIVATE",
          homeProduct: "me",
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
      const query = { name: "main", sql: "SELECT 1" };
      const widget = ({ id, projects }: { id: string; projects?: string[] }) => ({
        id,
        dashboardId: "board-1",
        name: id,
        graph: {
          version: 1,
          code: "export default () => null;",
          queries: [{ ...query, ...(projects ? { projects } : {}) }],
        },
        gridColumn: 0,
        gridRow: 0,
        colSpan: 4,
        rowSpan: 3,
      });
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
          queries: [{ ...query, projects: ["ops"] }],
        }),
        expect.objectContaining({
          name: "names-none",
          queries: [{ ...query, projects: [SHOP.id] }],
        }),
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
