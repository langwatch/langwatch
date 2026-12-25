/**
 * @vitest-environment jsdom
 * Which project a new widget reads: on a dashboard with no product, or whose saved Data from they
 * can't use, the one the person picks before anything can be added; on any other the project they
 * are in, named on the widget only where a saved Data from would send it elsewhere.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { CODING_PICKER_QUESTIONS, PICKER_QUESTIONS } from "@langwatch/analytics-catalogue";
import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type {
  DashboardDataFrom,
  DashboardProduct,
  DashboardProject,
} from "@langwatch/dashboard-contract";
import { Toaster, toaster } from "@langwatch/design-system/toaster";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import { finderPool } from "../model/template-library.ts";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

// jsdom loads no stylesheet, so the theme colours a chart frame is handed have no value to read.
vi.mock(import("@langwatch/design-system/color-mode"), async (importOriginal) => ({
  ...(await importOriginal()),
  getRawColorValue: () => "#123456",
}));

const TEST_PROJECT: DashboardProject = {
  id: HOME_BOARD.projectId,
  slug: "test-project",
  name: "Test Project",
};
/** Reads its member projects and holds no data of its own; only an admin is listed it. */
const ALL_SHOPS = { id: "proj-all", slug: "all-shops", name: "All shops", kind: "aggregate" };
const DOCS_HELPER = { id: "proj-docs", slug: "docs-helper", name: "Docs helper" };

type Created = { name: string; code: string; queries: { projects?: string[] }[] };

/** One empty board, which lists each widget made on it. */
function boardServer({
  homeProduct,
  dataFrom = null,
  readable,
}: {
  homeProduct: DashboardProduct;
  dataFrom?: DashboardDataFrom | null;
  readable: readonly (typeof TEST_PROJECT)[];
}) {
  const created: Created[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([
          {
            ...HOME_BOARD,
            homeProduct,
            dataFrom,
            id: "board-1",
            name: "Weekly review",
            description: null,
            createdById: "user-1",
            isStarred: false,
            updatedAt: new Date("2026-01-01"),
          },
        ]);
      case "boards.listStarred":
        return Promise.resolve([]);
      case "featureFlag.isEnabledForEachOrganization":
        return Promise.resolve({ enabledByOrganizationId: { "org-1": true } });
      case "organization.getScopeGraph":
        return Promise.resolve([
          {
            id: "org-1",
            teams: [
              {
                isPersonal: true,
                personalOf: "user-1",
                projects: [{ id: "proj-personal", slug: "personal", name: "Personal Workspace" }],
              },
            ],
          },
        ]);
      case "analytics.lwql.readableProjects":
        return Promise.resolve({ projects: readable });
      case "dashboardWidgets.list":
        return Promise.resolve(
          created.map(({ name, code, queries }, index) => ({
            id: `w-${index + 1}`,
            dashboardId: "board-1",
            name,
            graph: { version: 1, code, queries },
            gridColumn: 0,
            gridRow: index * 3,
            colSpan: 4,
            rowSpan: 3,
          })),
        );
      case "dashboardWidgets.create":
        created.push(call.input as Created);
        return Promise.resolve({ id: `w-${created.length}` });
      case "boards.update":
      case "dashboardWidgets.batchUpdateLayouts":
        return Promise.resolve({ success: true });
      default:
        return NO_PROCEDURES(call);
    }
  };
  /** The projects each query of each widget made names, in order. */
  const named = () => created.flatMap(({ queries }) => queries.map(({ projects }) => projects));
  return { answer, named };
}

/** Opens the board, with "Add a widget" open where `isAdding`. */
function openBoard({
  homeProduct = null,
  dataFrom,
  readable = [TEST_PROJECT, DOCS_HELPER],
  isAdding = true,
}: {
  homeProduct?: DashboardProduct;
  dataFrom?: DashboardDataFrom;
  readable?: readonly (typeof TEST_PROJECT)[];
  isAdding?: boolean;
} = {}) {
  const server = boardServer({ homeProduct, readable, ...(dataFrom ? { dataFrom } : {}) });
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    route: { params: { dashboardId: "board-1" }, query: isAdding ? { addBlock: "open" } : {} },
  });
  renderDashboards({
    element: (
      <>
        <DashboardBoardScreen />
        <Toaster />
      </>
    ),
    host,
    answer: server.answer,
  });
  return { ...server, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

const addDialog = async () => within(await screen.findByRole("dialog", { name: "Add a widget" }));

type AddDialog = Awaited<ReturnType<typeof addDialog>>;

/** A catalogue widget's row in "Add a widget". */
const rowOf = ({ dialog, question }: { dialog: AddDialog; question: string }) => {
  const row = dialog.getByText(question).closest("button");
  if (!row) throw new Error(`no row for "${question}"`);
  return row;
};

const TRAFFIC = PICKER_QUESTIONS.find(({ id }) => id === "traffic")!;
const trafficRow = (dialog: AddDialog) => rowOf({ dialog, question: TRAFFIC.question });
/** A Coding agents dashboard opens on these widgets instead (dashboards-finder.feature). */
const codingRow = (dialog: AddDialog) =>
  rowOf({ dialog, question: CODING_PICKER_QUESTIONS[0]!.question });

afterEach(() => {
  cleanup();
  toaster.remove();
});

describe("Add a widget on a dashboard with no product", () => {
  /** @scenario "With no product, I pick the project before adding a widget" */
  it("adds nothing until a project is picked, then names it on the widget and its card", async () => {
    const { named, user } = openBoard();
    const dialog = await addDialog();
    const picker = dialog.getByRole("combobox", { name: "Project" });
    await within(picker).findByRole("option", { name: DOCS_HELPER.name });

    expect(picker).toHaveDisplayValue("Pick a project");
    expect(trafficRow(dialog)).toBeDisabled();
    expect(dialog.getByRole("button", { name: "I'll build it myself" })).toBeDisabled();

    await user.selectOptions(picker, DOCS_HELPER.name);
    expect(dialog.getByRole("button", { name: "I'll build it myself" })).toBeEnabled();
    await user.click(trafficRow(dialog));

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toEqual([DOCS_HELPER.id]);
    const [footer] = await screen.findAllByTestId("widget-card-footer");
    expect(footer).toHaveTextContent("Project: Docs helper");
  });

  /** @scenario "With no product, I pick the project before adding a widget" */
  it("has the only project I read picked already", async () => {
    openBoard({ readable: [DOCS_HELPER] });
    const dialog = await addDialog();

    await waitFor(() => expect(trafficRow(dialog)).toBeEnabled());
    expect(dialog.getByRole("combobox", { name: "Project" })).toHaveValue(DOCS_HELPER.id);
  });
});

describe("Add a widget on a dashboard whose saved Data from I can't use", () => {
  /** @scenario "With saved data I can't use, I pick the project before adding a widget" */
  it.each([
    { homeProduct: "me", widgetRow: codingRow },
    { homeProduct: "llm-ops", widgetRow: trafficRow },
  ] as const)(
    "adds nothing until a project is picked, then names it ($homeProduct)",
    async ({ homeProduct, widgetRow }) => {
      const { named, user } = openBoard({
        homeProduct,
        dataFrom: { kind: "coding-agents", userId: "user-colleague" },
      });
      const dialog = await addDialog();
      const picker = await dialog.findByRole("combobox", { name: "Project" });
      await within(picker).findByRole("option", { name: DOCS_HELPER.name });

      expect(picker).toHaveDisplayValue("Pick a project");
      expect(widgetRow(dialog)).toBeDisabled();
      expect(dialog.getByRole("button", { name: "I'll build it myself" })).toBeDisabled();

      await user.selectOptions(picker, DOCS_HELPER.name);
      await user.click(widgetRow(dialog));

      await waitFor(() => expect(named().length).toBeGreaterThan(0));
      for (const projects of named()) expect(projects).toEqual([DOCS_HELPER.id]);
      const [footer] = await screen.findAllByTestId("widget-card-footer");
      expect(footer).toHaveTextContent("Project: Docs helper");
    },
  );
});

describe("the project choice of an admin who reads a combined project", () => {
  /** @scenario "A widget is never put on a combined project" */
  it("offers the ordinary projects, and never the combined one", async () => {
    openBoard({ readable: [TEST_PROJECT, DOCS_HELPER, ALL_SHOPS] });
    const picker = (await addDialog()).getByRole("combobox", { name: "Project" });

    await within(picker).findByRole("option", { name: DOCS_HELPER.name });

    expect(within(picker).getByRole("option", { name: TEST_PROJECT.name })).toBeInTheDocument();
    expect(within(picker).queryByRole("option", { name: ALL_SHOPS.name })).toBeNull();
  });

  /** @scenario "A widget is never put on a combined project" */
  it("has the one ordinary project picked already", async () => {
    openBoard({ readable: [DOCS_HELPER, ALL_SHOPS] });
    const dialog = await addDialog();

    await waitFor(() => expect(trafficRow(dialog)).toBeEnabled());
    expect(dialog.getByRole("combobox", { name: "Project" })).toHaveValue(DOCS_HELPER.id);
  });
});

describe("Add a widget on a Coding agents copy a team's project stores", () => {
  /** @scenario "A new widget on a Coding agents dashboard reads coding agents" */
  it("names no project, so the card reads my coding agents and not the team's app", async () => {
    const { named, user } = openBoard({
      homeProduct: "me",
      dataFrom: { kind: "coding-agents", userId: "user-1" },
    });

    await user.click(codingRow(await addDialog()));

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toBeUndefined();
    const [footer] = await screen.findAllByTestId("widget-card-footer");
    expect(footer).toHaveTextContent("Project: Your coding agents");
  });
});

describe("a template on an empty dashboard with no product", () => {
  /** @scenario "With no product, I pick the project before using a template" */
  it("waits for the project, then fills the dashboard with widgets naming it", async () => {
    const { named, user } = openBoard({ isAdding: false });
    const name = `Use ${finderPool({})[0]!.board.name}`;
    expect(await screen.findByRole("button", { name })).toBeDisabled();

    const picker = screen.getByRole("combobox", { name: "Project" });
    await within(picker).findByRole("option", { name: DOCS_HELPER.name });
    await user.selectOptions(picker, DOCS_HELPER.name);
    await user.click(screen.getByRole("button", { name }));

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toEqual([DOCS_HELPER.id]);
  });
});

describe("Add a widget on a dashboard of a project", () => {
  /** @scenario "A widget from the catalogue or Langy reads the project I am in" */
  it("asks for no project, and leaves the widget to the project it is in", async () => {
    const { named, user } = openBoard({ homeProduct: "llm-ops" });
    const dialog = await addDialog();

    expect(dialog.queryByRole("combobox", { name: "Project" })).toBeNull();
    await user.click(trafficRow(dialog));

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toBeUndefined();
  });

  /** @scenario "A widget from the catalogue or Langy reads the project I am in" */
  it("names the project I am in where the saved Data from is another", async () => {
    const { named, user } = openBoard({
      homeProduct: "llm-ops",
      dataFrom: { kind: "project", projectId: DOCS_HELPER.id },
    });

    await user.click(trafficRow(await addDialog()));

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toEqual([TEST_PROJECT.id]);
  });

  /** @scenario "A widget from the catalogue or Langy reads the project I am in" */
  it("names the project I am in on a template's widgets too", async () => {
    const { named, user } = openBoard({
      homeProduct: "llm-ops",
      dataFrom: { kind: "project", projectId: DOCS_HELPER.id },
      isAdding: false,
    });

    await user.click(
      await screen.findByRole("button", { name: `Use ${finderPool({})[0]!.board.name}` }),
    );

    await waitFor(() => expect(named().length).toBeGreaterThan(0));
    for (const projects of named()) expect(projects).toEqual([TEST_PROJECT.id]);
  });
});
