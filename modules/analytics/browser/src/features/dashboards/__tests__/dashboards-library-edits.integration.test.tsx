/**
 * @vitest-environment jsdom
 * Deleting, renaming and duplicating a board from the organization's Dashboards library.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardScope } from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  COMBINED,
  IN_VIEW,
  inputsTo,
  type LibraryAnswers,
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

      expect(await screen.findByRole("menuitem", { name: "Move to product…" })).toBeVisible();
      expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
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
        "its own on another member's coding agents, now my own",
        { kind: "coding-agents", userId: "user-colleague" },
        { projects: ["ops"] },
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

    /** A stored widget of "Shop board" whose one query names these projects, or none. */
    const shopWidget = ({ name, projects }: { name: string; projects?: string[] }) => ({
      id: `widget-${name}`,
      dashboardId: "board-shop",
      name,
      graph: {
        version: 1,
        code: "export default () => null;",
        queries: [{ name: "main", sql: "SELECT 1", ...(projects ? { projects } : {}) }],
      },
      gridColumn: 0,
      gridRow: 0,
      colSpan: 4,
      rowSpan: 3,
    });

    /** @scenario "A copy keeps the projects its widgets name" */
    it("switches only the widgets that name no project to my own coding agents", async () => {
      const { host, calls } = await duplicateReading(
        { kind: "coding-agents", userId: "user-colleague" },
        {
          scope: "ORGANIZATION",
          answers: {
            "dashboardWidgets.list": [
              shopWidget({ name: "Ops errors", projects: ["ops"] }),
              shopWidget({ name: "Sessions" }),
            ],
            "dashboardWidgets.create": { id: "copy-widget" },
          },
        },
      );

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        expect.objectContaining({ dataFrom: { kind: "coding-agents", userId: "user-1" } }),
      ]);
      expect(inputsTo(calls, "dashboardWidgets.create")).toEqual([
        expect.objectContaining({
          name: "Ops errors",
          queries: [{ name: "main", sql: "SELECT 1", projects: ["ops"] }],
        }),
        expect.objectContaining({
          name: "Sessions",
          queries: [{ name: "main", sql: "SELECT 1" }],
        }),
      ]);
    });

    /** @scenario "A copy keeps the projects its widgets name" */
    it("says so and leaves no copy when the server refuses a project a widget names", async () => {
      const { host, calls } = await duplicateReading(
        { kind: "coding-agents", userId: "user-colleague" },
        {
          scope: "ORGANIZATION",
          answers: {
            "dashboardWidgets.list": [shopWidget({ name: "Ops errors", projects: ["ops"] })],
            "dashboardWidgets.create": new UiProcedureRefusal("project_not_found", 404),
          },
        },
      );

      await waitFor(() => expect(host.failures).toHaveLength(1));
      await waitFor(() =>
        expect(inputsTo(calls, "boards.delete")).toEqual([
          { projectId: IN_VIEW.id, dashboardId: "board-new" },
        ]),
      );
      // Asked once, as named: never tried again on another source.
      expect(inputsTo(calls, "dashboardWidgets.create")).toEqual([
        expect.objectContaining({
          queries: [{ name: "main", sql: "SELECT 1", projects: ["ops"] }],
        }),
      ]);
      expect(host.navigations).toEqual([]);
      expect(screen.queryByText(/is incomplete$/)).toBeNull();
    });

    /** Every write a copy made, by path: a refused one stops at the first, nothing to undo. */
    const writes = (calls: readonly UiProcedureCall[]) =>
      calls
        .map(({ path }) => path)
        .filter((path) => /^(boards|dashboardWidgets)\.(batch|create|delete|set|up)/.test(path));

    /** @scenario "A copy that can't be completed leaves nothing" */
    it.each([
      { named: "I can't read", id: "secret", title: "Project not found" },
      { named: "combining others", id: COMBINED.id, title: "This dashboard can't be copied" },
    ])("makes nothing where a widget names a project $named", async ({ id, title }) => {
      const { host, calls } = await duplicateReading(null, {
        answers: {
          "dashboardWidgets.list": [shopWidget({ name: "Refused", projects: [id] })],
          "boards.delete": new UiProcedureRefusal("permission_denied", 403),
        },
      });

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures.map((failure) => resolveUiFailureCopy(failure).title)).toEqual([title]);
      expect(writes(calls)).toEqual([]);
      expect(host.navigations).toEqual([]);
    });

    /** @scenario "A copy that can't be completed leaves nothing" */
    it("says the copy is incomplete and still there when it can't be removed", async () => {
      const { host } = await duplicateReading(null, {
        answers: {
          "dashboardWidgets.list": [shopWidget({ name: "Sessions" })],
          "dashboardWidgets.create": new UiProcedureRefusal("permission_denied", 403),
          "boards.delete": new UiProcedureRefusal("permission_denied", 403),
        },
      });

      expect(await screen.findByText('"Shop board copy" is incomplete')).toBeVisible();
      expect(screen.getByText(/^It's missing widgets and couldn't be removed\./)).toBeVisible();
      expect(host.failures).toHaveLength(1);
      expect(host.navigations).toEqual([]);
    });

    /** @scenario "A copy of a board keeps its Data from" */
    it("sets none on the copy of a board never picked", async () => {
      const { host, calls } = await duplicateReading(null);

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        { projectId: IN_VIEW.id, name: "Shop board copy", scope: "PROJECT" },
      ]);
    });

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
          title: "This dashboard can't be copied",
          description:
            "It reads a project that combines several projects. Open one of them and make a new dashboard there.",
        }),
      ]);
      expect(writes(calls)).toEqual(["boards.createAtScope"]);
      expect(host.navigations).toEqual([]);
    });
  });
});
