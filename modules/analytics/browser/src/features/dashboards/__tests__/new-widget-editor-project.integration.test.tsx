/**
 * @vitest-environment jsdom
 * The project a widget written in the editor reads: picked before the editor opens on a dashboard
 * with no product, then the same in the project row, the preview's run and what Save stores. Only
 * the sandboxed frame is stood in for, since jsdom cannot run it.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardProduct, DashboardProject } from "@langwatch/dashboard-contract";
import { Toaster, toaster } from "@langwatch/design-system/toaster";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const { frames } = vi.hoisted(() => ({
  frames: new WeakMap<Element, SandboxedChartFrameProps>(),
}));

vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => (
    <div
      data-testid="sandboxed-frame"
      ref={(element) => {
        if (element) frames.set(element, props);
      }}
    />
  ),
}));

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

/** The project in view, which stores the dashboard. */
const STORING: DashboardProject = {
  id: HOME_BOARD.projectId,
  slug: "test-project",
  name: "Test Project",
};
const DOCS_HELPER = { id: "proj-docs", slug: "docs-helper", name: "Docs helper" };

type Query = { name: string; sql: string; projects?: string[] | null };
type Written = { id?: string; name: string; code: string; queries: Query[] };
type Readable = readonly (typeof STORING)[];

/** Longer than the preview waits for the draft to settle. */
const PREVIEW_SETTLES = { timeout: 3_000 };

/** One dashboard, the widgets written to it, and what each query run was sent. */
function boardServer({
  homeProduct,
  stored,
  readable,
}: {
  homeProduct: DashboardProduct;
  stored: readonly Written[];
  /** What each read of the projects answers, in turn; the last answers every later one. */
  readable: readonly (Readable | Error | Promise<Readable>)[];
}) {
  const widgets = [...stored];
  const created: Written[] = [];
  const updated: Written[] = [];
  const runs: { projects?: string[] }[] = [];
  const reads = { count: 0 };
  const readProjects = async () => {
    const answer = readable[Math.min(reads.count, readable.length - 1)];
    reads.count += 1;
    if (answer instanceof Error) throw answer;
    return { projects: await answer };
  };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([
          {
            ...HOME_BOARD,
            homeProduct,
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
      case "analytics.lwql.readableProjects":
        return readProjects();
      case "analytics.lwql.query":
        runs.push(call.input as { projects?: string[] });
        return Promise.resolve({
          columns: [{ name: "n", type: "UInt64" }],
          rows: [],
          statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
          diagnostics: [],
          followsTimeWindow: false,
          followsGranularity: false,
        });
      case "dashboardWidgets.list":
        return Promise.resolve(
          widgets.map(({ id, name, code, queries }, index) => ({
            id,
            dashboardId: "board-1",
            name,
            graph: { version: 1, code, queries },
            gridColumn: 0,
            gridRow: index * 3,
            colSpan: 4,
            rowSpan: 3,
          })),
        );
      case "dashboardWidgets.create": {
        const id = `made-${created.length + 1}`;
        created.push(call.input as Written);
        widgets.push({ ...(call.input as Written), id });
        return Promise.resolve({ id });
      }
      case "dashboardWidgets.update":
        updated.push(call.input as Written);
        return Promise.resolve({ success: true });
      case "dashboardWidgets.updateLayout":
        return Promise.resolve({ success: true });
      default:
        return NO_PROCEDURES(call);
    }
  };
  return { answer, created, updated, runs };
}

/** Opens the dashboard at the editor's own address, as a bookmark or a reload does. */
function openEditorAddress({
  homeProduct = null,
  target = "new",
  stored = [],
  readable = [[STORING, DOCS_HELPER]],
}: {
  homeProduct?: DashboardProduct;
  target?: string;
  stored?: readonly Written[];
  readable?: Parameters<typeof boardServer>[0]["readable"];
} = {}) {
  const server = boardServer({ homeProduct, stored, readable });
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    route: { params: { dashboardId: "board-1" }, query: { editWidget: target } },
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
  return { ...server, host, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

type User = ReturnType<typeof userEvent.setup>;

const editorTab = () => screen.queryByRole("tab", { name: "API / MCP" });

/** The open editor's drawer, on its Queries tab. */
async function editorOnQueries(user: User): Promise<HTMLElement> {
  await screen.findByRole("tab", { name: "API / MCP" });
  const drawer = screen
    .getAllByRole("dialog")
    .find((dialog) => within(dialog).queryByRole("tab", { name: "API / MCP" }));
  if (!drawer) throw new Error("the editor did not open");
  await user.click(within(drawer).getByRole("tab", { name: /^Queries/ }));
  return drawer;
}

/** The choice of a project put before the editor; the empty board behind it has one too. */
const choice = async () => within(await screen.findByRole("dialog", { name: "New widget" }));

/** Picks a project in that choice, then goes on to the editor. */
async function pickThenOpen({ user, name }: { user: User; name: string }) {
  const dialog = await choice();
  const picker = await dialog.findByRole("combobox", { name: "Project" });
  await within(picker).findByRole("option", { name });
  await user.selectOptions(picker, name);
  await user.click(dialog.getByRole("button", { name: "Continue" }));
}

/** Runs one of a frame's queries, as the widget's code does on load. */
async function runIn({ frame, queryName }: { frame: Element; queryName: string }) {
  const props = frames.get(frame);
  if (!props) throw new Error("the frame never rendered");
  await act(async () => {
    await props.executeQuery({ queryName, params: {}, signal: new AbortController().signal });
  });
}

/** The preview once it has been drawn again, after `before`. */
const redrawnPreview = ({ drawer, before }: { drawer: HTMLElement; before: Element }) =>
  waitFor(() => {
    const frame = within(drawer).getByTestId("sandboxed-frame");
    if (frame === before) throw new Error("the preview has not been drawn again yet");
    return frame;
  }, PREVIEW_SETTLES);

const saveIn = ({ user, drawer }: { user: User; drawer: HTMLElement }) =>
  user.click(within(drawer).getByRole("button", { name: "Save" }));

const projectsOf = (written: Written | undefined) =>
  written?.queries.map(({ projects }) => projects ?? null);

afterEach(() => {
  cleanup();
  toaster.remove();
});

describe("the new-widget editor's address on a dashboard with no product", () => {
  /** @scenario "With no product, an editor opened by its address waits for a project" */
  it("asks for the project first, after a reload too, then previews and saves it", async () => {
    const { user } = openEditorAddress();
    await pickThenOpen({ user, name: DOCS_HELPER.name });
    await screen.findByRole("tab", { name: "API / MCP" });

    cleanup();
    const reloaded = openEditorAddress();
    const dialog = await choice();
    const picker = dialog.getByRole("combobox", { name: "Project" });
    await within(picker).findByRole("option", { name: DOCS_HELPER.name });
    expect(picker).toHaveDisplayValue("Pick a project");
    expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByTestId("sandboxed-frame")).toBeNull();
    expect(editorTab()).toBeNull();

    await pickThenOpen({ user: reloaded.user, name: DOCS_HELPER.name });
    const drawer = await editorOnQueries(reloaded.user);
    await runIn({ frame: within(drawer).getByTestId("sandboxed-frame"), queryName: "main" });
    await saveIn({ user: reloaded.user, drawer });

    await waitFor(() => expect(reloaded.created).toHaveLength(1));
    expect(reloaded.runs[0]?.projects).toEqual([DOCS_HELPER.id]);
    expect(projectsOf(reloaded.created[0])).toEqual([[DOCS_HELPER.id]]);
  });

  /** @scenario "With no product, an editor opened by its address waits for a project" */
  it("opens at once on the only project I read", async () => {
    const { user } = openEditorAddress({ readable: [[DOCS_HELPER]] });

    const drawer = await editorOnQueries(user);

    expect(within(drawer).getByTestId("query-projects")).toHaveTextContent(DOCS_HELPER.name);
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  /** @scenario "With no product, an editor opened by its address waits for a project" */
  it("leaves the editor's address on Cancel", async () => {
    const { host, user } = openEditorAddress();

    await user.click((await choice()).getByRole("button", { name: "Cancel" }));

    expect(host.lastQuery).toEqual({ editWidget: void 0 });
  });
});

describe("a widget's projects in the editor", () => {
  /** @scenario "With no product, the last project of a query can't be removed" */
  it("keeps a query's only project, and says why without a mouse", async () => {
    const { created, user } = openEditorAddress();
    await pickThenOpen({ user, name: DOCS_HELPER.name });
    const drawer = await editorOnQueries(user);
    const row = within(within(drawer).getByTestId("query-projects"));
    const remove = await row.findByRole("button", { name: `Remove ${DOCS_HELPER.name}` });

    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription(
      "This dashboard has no project of its own. Add another project before removing this one.",
    );
    act(() => remove.focus());
    expect(remove).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(remove);
    await saveIn({ user, drawer });

    await waitFor(() => expect(created).toHaveLength(1));
    expect(projectsOf(created[0])).toEqual([[DOCS_HELPER.id]]);
  });

  /** @scenario "With no product, the last project of a query can't be removed" */
  it("removes either project once a query names two", async () => {
    const { created, user } = openEditorAddress();
    await pickThenOpen({ user, name: DOCS_HELPER.name });
    const drawer = await editorOnQueries(user);
    const row = within(within(drawer).getByTestId("query-projects"));

    await user.click(await row.findByRole("button", { name: /Add project/ }));
    await user.click(await screen.findByRole("menuitem", { name: STORING.name }));
    await user.click(await row.findByRole("button", { name: `Remove ${DOCS_HELPER.name}` }));

    expect(row.getByRole("button", { name: `Remove ${STORING.name}` })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await saveIn({ user, drawer });
    await waitFor(() => expect(created).toHaveLength(1));
    expect(projectsOf(created[0])).toEqual([[STORING.id]]);
  });

  /** @scenario "In a product, removing a query's last project leaves it to the dashboard" */
  it("previews and stores the dashboard's own project once the last one is removed", async () => {
    const { updated, runs, user } = openEditorAddress({
      homeProduct: HOME_BOARD.homeProduct,
      target: "w-1",
      stored: [
        {
          id: "w-1",
          name: "Traces",
          code: "export default function Traces() { return null; }",
          queries: [{ name: "main", sql: "SELECT 1", projects: [DOCS_HELPER.id] }],
        },
      ],
    });
    const drawer = await editorOnQueries(user);
    const before = within(drawer).getByTestId("sandboxed-frame");

    await user.click(
      await within(drawer).findByRole("button", { name: `Remove ${DOCS_HELPER.name}` }),
    );
    await runIn({ frame: await redrawnPreview({ drawer, before }), queryName: "main" });
    expect(within(drawer).getByTestId("query-projects")).toHaveTextContent(
      "Test Project (the board's project)",
    );
    await saveIn({ user, drawer });

    await waitFor(() => expect(updated).toHaveLength(1));
    expect(projectsOf(updated[0])).toEqual([null]);
    // Naming none, the run is bound to the project in view, which is the dashboard's own.
    expect(runs.map(({ projects }) => projects)).toEqual([undefined]);
  });

  /** @scenario "The editor previews and saves the same projects" */
  it("starts an added query on its sibling's project, in the preview and in what is saved", async () => {
    const { created, runs, user } = openEditorAddress();
    await pickThenOpen({ user, name: DOCS_HELPER.name });
    const drawer = await editorOnQueries(user);
    const before = within(drawer).getByTestId("sandboxed-frame");

    await user.click(within(drawer).getByTestId("analytics-widget-add-query"));
    await runIn({ frame: await redrawnPreview({ drawer, before }), queryName: "query2" });
    await saveIn({ user, drawer });

    await waitFor(() => expect(created).toHaveLength(1));
    expect(runs.at(-1)?.projects).toEqual([DOCS_HELPER.id]);
    expect(projectsOf(created[0])).toEqual([[DOCS_HELPER.id], [DOCS_HELPER.id]]);
  });

  /** @scenario "The editor previews and saves the same projects" */
  it("keeps what each query reads when only the title changes", async () => {
    const { updated, runs, user } = openEditorAddress({
      target: "w-1",
      stored: [
        {
          id: "w-1",
          name: "Traces",
          code: "export default function Traces() { return null; }",
          queries: [
            { name: "main", sql: "SELECT 1", projects: [DOCS_HELPER.id] },
            { name: "other", sql: "SELECT 2" },
          ],
        },
      ],
    });
    const drawer = await editorOnQueries(user);
    await runIn({ frame: within(drawer).getByTestId("sandboxed-frame"), queryName: "other" });

    await user.click(within(drawer).getByRole("button", { name: "Rename Traces" }));
    const title = within(drawer).getByDisplayValue("Traces");
    await user.clear(title);
    await user.type(title, "Weekly traces{Enter}");
    await saveIn({ user, drawer });

    await waitFor(() => expect(updated).toHaveLength(1));
    expect(updated[0]?.name).toBe("Weekly traces");
    expect(runs[0]?.projects).toEqual([STORING.id]);
    expect(projectsOf(updated[0])).toEqual([[DOCS_HELPER.id], null]);
  });
});

describe("the choice of a project", () => {
  const LOADING = "Loading your projects…";

  /** @scenario "The project choice says when projects are loading, missing or not loaded" */
  it("says the projects are loading, then offers them", async () => {
    let resolve: (projects: Readable) => void = () => void 0;
    const held = new Promise<Readable>((settle) => {
      resolve = settle;
    });
    openEditorAddress({ readable: [held] });
    const picker = (await choice()).getByRole("combobox", { name: "Project" });

    expect(picker).toBeDisabled();
    expect(picker).toHaveDisplayValue(LOADING);
    resolve([STORING, DOCS_HELPER]);

    await within(picker).findByRole("option", { name: DOCS_HELPER.name });
    expect(picker).toBeEnabled();
  });

  /** @scenario "The project choice says when projects are loading, missing or not loaded" */
  it("says the projects failed to load, and Retry reads them again", async () => {
    const { user } = openEditorAddress({
      readable: [new UiProcedureRefusal("internal", 500), [STORING, DOCS_HELPER]],
    });

    const dialog = await choice();
    expect(await dialog.findByText("Couldn't load your projects")).toBeVisible();
    expect(dialog.queryByRole("combobox", { name: "Project" })).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Retry" }));

    await pickThenOpen({ user, name: DOCS_HELPER.name });
    expect(await screen.findByRole("tab", { name: "API / MCP" })).toBeInTheDocument();
  });

  /** @scenario "The project choice says when projects are loading, missing or not loaded" */
  it("says there is no project to pick", async () => {
    openEditorAddress({ readable: [[]] });

    const dialog = await choice();
    expect(await dialog.findByText("You have no project to pick")).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(dialog.getByRole("button", { name: "Continue" })).toBeDisabled();
  });
});
