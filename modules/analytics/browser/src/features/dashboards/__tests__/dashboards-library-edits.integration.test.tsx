/**
 * @vitest-environment jsdom
 * Deleting, renaming and duplicating a board from the organization's Dashboards library, and its
 * "Star on…" areas.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ALPHA,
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

describe("the Dashboards library's board edits", () => {
  describe("when the member deletes a board of a project they may delete in", () => {
    /** @scenario "Delete, rename and duplicate from the library" */
    it("asks first, deletes it from its own project, says so, and lists it no more", async () => {
      const { host, calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

      await waitFor(() =>
        expect(inputsTo(calls, "boards.delete")).toEqual([
          { projectId: SHOP.id, dashboardId: "board-shop" },
        ]),
      );
      await waitFor(() =>
        expect(host.successes.map((notice) => notice.title)).toEqual(['"Shop board" deleted']),
      );
      await waitFor(() => expect(screen.queryByRole("link", { name: "Shop board" })).toBeNull());
    });

    /** @scenario "Delete, rename and duplicate from the library" */
    it("offers no delete on an Organization board of a project they cannot read", async () => {
      const { user } = renderLibrary();

      const actions = await screen.findByRole("button", { name: "Actions for Everyone's board" });
      await user.click(actions);

      expect(await screen.findByRole("menuitem", { name: "Duplicate to edit" })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    });
  });

  describe("given the member starred boards before stars were dropped", () => {
    /** @scenario "Delete, rename and duplicate from the library" */
    it("offers no Star, Unstar or star toggle on any row, since the library reads no stars", async () => {
      const { user } = renderLibrary({
        listed: [row({ id: "board-shop", name: "Shop board" })],
      });

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));

      expect(await screen.findByRole("menuitem", { name: "Rename" })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Unstar" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: "Move up" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Unstar Shop board" })).toBeNull();
    });
  });

  describe("when the member renames a board they may edit", () => {
    /** @scenario "Delete, rename and duplicate from the library" */
    it("saves the name in place in its own project on Enter, and says so", async () => {
      const { host, calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
      const field = await screen.findByRole("textbox", { name: "Dashboard name" });
      await user.clear(field);
      await user.type(field, "Checkout{Enter}");

      await waitFor(() =>
        expect(inputsTo(calls, "boards.update")).toEqual([
          { projectId: SHOP.id, dashboardId: "board-shop", name: "Checkout" },
        ]),
      );
      await waitFor(() =>
        expect(host.successes.map((notice) => notice.title)).toEqual(["Dashboard renamed"]),
      );
      expect(await screen.findByRole("link", { name: "Checkout" })).toBeVisible();
    });

    /** @scenario "Delete, rename and duplicate from the library" */
    it("saves nothing on Escape", async () => {
      const { calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
      await user.type(await screen.findByRole("textbox", { name: "Dashboard name" }), "x{Escape}");

      expect(await screen.findByRole("link", { name: "Shop board" })).toBeVisible();
      expect(inputsTo(calls, "boards.update")).toEqual([]);
    });

    /** @scenario "Delete, rename and duplicate from the library" */
    it("offers no Rename on a board of a project they cannot edit in", async () => {
      const { user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Everyone's board" }));

      expect(await screen.findByRole("menuitem", { name: "Star on…" })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    });
  });

  describe("given I starred a board on my personal project and on Alpha", () => {
    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it('lists no personal project under "Star on…", though the board is on mine', async () => {
      const on = (projectId: string) => ({
        sidebar: { area: "llm-ops", projectId },
        addedIds: ["board-shop"],
        removedIds: [],
      });
      const { user } = renderLibrary({
        answers: { "boards.sidebarPlacements": { sidebars: [on(PERSONAL.id), on(ALPHA.id)] } },
      });

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Star on…" }));
      // Alpha shows once the placements and the scope graph have both answered.
      await screen.findByRole("menuitemcheckbox", { name: ALPHA.name });
      const areas = screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent);

      expect(areas).toContain(IN_VIEW.name);
      expect(areas).not.toContain(PERSONAL.name);
    });
  });

  describe("given a board of another project, starred on no project", () => {
    /** @scenario '"Star on…" places a board on the areas that matter to it, for me only' */
    it('lists the project in view under "Star on…", unticked', async () => {
      // Alpha is in the store and the scope graph, but neither the board's, in view nor starred on.
      const { user } = renderLibrary({ storeProjects: [IN_VIEW, ALPHA] });

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Star on…" }));

      const inView = await screen.findByRole("menuitemcheckbox", { name: IN_VIEW.name });
      expect(inView).toHaveAttribute("aria-checked", "false");
      const listed = screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent);
      expect(listed).not.toContain(ALPHA.name);
    });
  });

  describe("when the member duplicates a board", () => {
    /** @scenario "Delete, rename and duplicate from the library" */
    it("copies it into the store project, opens it, and names the copy", async () => {
      const { host, calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

      await waitFor(() =>
        expect(host.successes.map((notice) => notice.title)).toEqual([
          'Duplicated as "Shop board copy"',
        ]),
      );
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Shop board copy",
          scope: "PRIVATE",
          dataFrom: { kind: "project", projectId: SHOP.id },
        },
      ]);
      expect(inputsTo(calls, "dashboardWidgets.list")).toEqual([
        { projectId: SHOP.id, dashboardId: "board-shop" },
      ]);
      expect(inputsTo(calls, "boards.setScope")).toEqual([]);
      expect(host.navigations).toEqual(["/dashboards/board-new"]);
    });

    /** @scenario "A copy from the library stored in another project is Only me" */
    it.each(["PROJECT", "ORGANIZATION"] as const)(
      "makes an Only me copy of another project's %s board",
      async (scope) => {
        const { host, calls } = await duplicateReading(null, { scope, project: SHOP });

        await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          expect.objectContaining({ projectId: IN_VIEW.id, scope: "PRIVATE" }),
        ]);
      },
    );

    /** @scenario "A copy from the library keeps the board's product and scope" */
    it("keeps the scope the server holds, not the listed one, in the board's own project", async () => {
      const { host, calls } = await duplicateReading(null, {
        scope: "ORGANIZATION",
        listedScope: "PROJECT",
      });

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { projectId: IN_VIEW.id, name: "Shop board copy", scope: "ORGANIZATION" },
      ]);
    });

    /** @scenario "Delete, rename and duplicate from the library" */
    it("keeps an Only me board Only me, opened by id", async () => {
      const { host, calls, user } = renderLibrary({
        listed: [row({ id: "board-mine", name: "My notes", scope: "PRIVATE" })],
      });

      await user.click(await screen.findByRole("button", { name: "Actions for My notes" }));
      await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        expect.objectContaining({ name: "My notes copy", scope: "PRIVATE" }),
      ]);
      expect(inputsTo(calls, "boards.setScope")).toEqual([]);
    });

    /** @scenario "A copy from the library keeps the board's product and scope" */
    it("keeps the product of a board homed outside LLM Ops, at its scope", async () => {
      const { host, calls, user } = renderLibrary({
        listed: [
          row({
            id: "board-gw",
            name: "Key spend",
            scope: "ORGANIZATION",
            homeProduct: "gateway",
            project: IN_VIEW,
          }),
        ],
      });

      await user.click(await screen.findByRole("button", { name: "Actions for Key spend" }));
      await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Key spend copy",
          scope: "ORGANIZATION",
          homeProduct: "gateway",
        },
      ]);
      expect(inputsTo(calls, "boards.create")).toEqual([]);
    });

    /**
     * Duplicates "Shop board" as "user-1", the server holding `dataFrom` and `scope` for it; the
     * store project owns it unless a test names another.
     */
    async function duplicateReading(
      dataFrom: unknown,
      {
        scope = "PROJECT",
        listedScope = scope,
        project = IN_VIEW,
        answers = {},
      }: {
        scope?: DashboardScope;
        listedScope?: DashboardScope;
        project?: typeof SHOP;
        answers?: LibraryAnswers;
      } = {},
    ) {
      const library = renderLibrary({
        listed: [row({ id: "board-shop", name: "Shop board", scope: listedScope, project })],
        answers: { "boards.getById": { dataFrom, scope, projectId: project.id }, ...answers },
      });
      await library.user.click(
        await screen.findByRole("button", { name: "Actions for Shop board" }),
      );
      await library.user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
      return library;
    }

    /** @scenario "A copy of a board keeps its Data from" */
    it.each([
      ["a project", { kind: "project", projectId: "ops" }],
      ["all my data", { kind: "all" }],
      ["my own coding agents", { kind: "coding-agents", userId: "user-1" }],
    ])("makes the copy at the board's scope and Data from: %s", async (_source, dataFrom) => {
      const { host, calls } = await duplicateReading(dataFrom, { scope: "ORGANIZATION" });

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.getById")).toEqual([
        { projectId: IN_VIEW.id, dashboardId: "board-shop" },
      ]);
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { projectId: IN_VIEW.id, name: "Shop board copy", scope: "ORGANIZATION", dataFrom },
      ]);
      expect(inputsTo(calls, "boards.setDataFrom")).toEqual([]);
    });

    /** @scenario "A copy of a board keeps its Data from" */
    it.each(["ORGANIZATION", "PROJECT"] as const)(
      "makes an Only me copy on my own coding agents of a colleague's %s board on theirs",
      async (scope) => {
        const theirs = { kind: "coding-agents", userId: "user-colleague" };
        const { host, calls } = await duplicateReading(theirs, { scope });

        await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
        expect(inputsTo(calls, "boards.createAtScope")).toEqual([
          {
            projectId: IN_VIEW.id,
            name: "Shop board copy",
            scope: "PRIVATE",
            dataFrom: { kind: "coding-agents", userId: "user-1" },
          },
        ]);
      },
    );

    /** @scenario "A copy of a board keeps its Data from" */
    it.each([
      [
        "none on another member's coding agents, now my own",
        { kind: "coding-agents", userId: "user-colleague" },
        {},
      ],
      [
        "its own on my coding agents",
        { kind: "coding-agents", userId: "user-1" },
        { projects: ["ops"] },
      ],
      ["its own on all my data", { kind: "all" }, { projects: ["ops"] }],
      ["its own on a board never picked", null, { projects: ["ops"] }],
    ])("has the copied widget name projects: %s", async (_source, dataFrom, named) => {
      const query = { name: "main", sql: "SELECT 1" };
      const widget = {
        id: "widget-1",
        dashboardId: "board-shop",
        name: "Sessions",
        graph: {
          version: 1,
          code: "export default () => null;",
          queries: [{ ...query, projects: ["ops"] }],
        },
        gridColumn: 0,
        gridRow: 0,
        colSpan: 4,
        rowSpan: 3,
      };
      const { host, calls } = await duplicateReading(dataFrom, {
        answers: {
          "dashboardWidgets.list": [widget],
          "dashboardWidgets.create": { id: "copy-widget-1" },
        },
      });

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "dashboardWidgets.create")).toEqual([
        expect.objectContaining({ queries: [{ ...query, ...named }] }),
      ]);
    });

    /** @scenario "A copy of a board keeps its Data from" */
    it("sets none on the copy of a board never picked", async () => {
      const { host, calls } = await duplicateReading(null);

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { projectId: IN_VIEW.id, name: "Shop board copy", scope: "PROJECT" },
      ]);
    });

    /** Every write a copy made, by path: a refused one stops at the first, nothing to undo. */
    const writes = (calls: readonly UiProcedureCall[]) =>
      calls
        .map(({ path }) => path)
        .filter((path) => /^(boards|dashboardWidgets)\.(batch|create|delete|set|up)/.test(path));

    /** @scenario "A copy of a board keeps its Data from" */
    it("says why and leaves no copy when the server refuses the Data from", async () => {
      const { host, calls } = await duplicateReading(
        { kind: "project", projectId: "secret" },
        {
          answers: {
            "boards.createAtScope": new UiProcedureRefusal("dashboard_data_from_refused", 403),
          },
        },
      );

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures.map((failure) => resolveUiFailureCopy(failure))).toEqual([
        expect.objectContaining({
          title: "You can't read that data",
          description:
            "You can't read the data chosen for this dashboard. Nothing was changed or copied.",
        }),
      ]);
      expect(writes(calls)).toEqual(["boards.createAtScope"]);
      expect(host.navigations).toEqual([]);
    });

    /** @scenario "Duplicating a board on a combined project makes no copy and says why" */
    it("says to pick one project first, and leaves no copy", async () => {
      const { host, calls } = await duplicateReading(
        { kind: "project", projectId: "combined" },
        {
          answers: {
            "boards.createAtScope": new UiProcedureRefusal("dashboard_data_from_refused", 403, {
              kind: "aggregate",
            }),
          },
        },
      );

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures.map((failure) => resolveUiFailureCopy(failure))).toEqual([
        expect.objectContaining({
          title: "Pick one project first",
          description:
            "A dashboard can't read a project that combines several projects. Pick one project first.",
        }),
      ]);
      expect(writes(calls)).toEqual(["boards.createAtScope"]);
      expect(host.navigations).toEqual([]);
    });
  });
});
