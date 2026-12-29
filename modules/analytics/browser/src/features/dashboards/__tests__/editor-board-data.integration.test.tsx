/**
 * @vitest-environment jsdom
 * The widget editor against what its dashboard reads: a source I can't use, one still being read,
 * one that changes, and one saved with the dashboard. The sandboxed frame is stood in for.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { DashboardDataFrom } from "@langwatch/dashboard-contract";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => <FrameStandIn {...props} />,
}));

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const ME = "user-1";
const MY_AGENTS = `personal-${ME}`;
/** The project in view, which the dashboard belongs to. */
const IN_VIEW = { id: HOME_BOARD.projectId, slug: "test-project", name: "Test Project" };
const OPS = { id: "ops", slug: "ops", name: "Ops" };
const COLLEAGUES_AGENTS: DashboardDataFrom = { kind: "coding-agents", userId: "user-colleague" };
const LOADING = "Loading this dashboard's data";

/** Runs the widget's `main` query once on load, as the widget's own code does. */
function FrameStandIn({ executeQuery }: SandboxedChartFrameProps) {
  const [runOnLoad] = useState(() => executeQuery);
  useEffect(() => {
    const { signal } = new AbortController();
    void runOnLoad({ queryName: "main", params: {}, signal }).catch(() => void 0);
  }, [runOnLoad]);
  return <div data-testid="sandboxed-frame" />;
}

const widgetNaming = (projects?: string[]) => ({
  id: "w-1",
  dashboardId: "board-1",
  name: "Agent sessions",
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

type Written = { queries: { projects?: string[] | null }[] };

/** Opens the editor at its own address, on the stored widget or a new one. */
function openEditorOn({
  dataFrom,
  target = "w-1",
  widget = widgetNaming(),
  myData = Promise.resolve(),
  readable = Promise.resolve([IN_VIEW, OPS]),
}: {
  dataFrom: DashboardDataFrom;
  target?: "w-1" | "new";
  widget?: ReturnType<typeof widgetNaming>;
  /** Settles when my own personal project may be read. */
  myData?: Promise<void>;
  readable?: Promise<readonly (typeof OPS)[]>;
}) {
  let saved = dataFrom;
  const runs: (string[] | undefined)[] = [];
  const created: Written[] = [];
  const answer = async (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return [
          {
            ...HOME_BOARD,
            id: "board-1",
            name: "Agent health",
            description: null,
            createdById: ME,
            dataFrom: saved,
            isStarred: false,
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        ];
      case "boards.listStarred":
        return [];
      case "dashboardWidgets.list":
        return [widget];
      case "featureFlag.isEnabledForEachOrganization":
        return { enabledByOrganizationId: { "org-1": true } };
      case "analytics.lwql.readableProjects":
        return { projects: await readable };
      case "organization.getScopeGraph":
        await myData;
        return [
          {
            id: "org-1",
            teams: [{ isPersonal: true, personalOf: ME, projects: [{ id: MY_AGENTS }] }],
          },
        ];
      case "analytics.lwql.query":
        runs.push((call.input as { projects?: string[] }).projects);
        return {
          columns: [{ name: "n", type: "UInt64" }],
          rows: [],
          statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
          diagnostics: [],
          followsTimeWindow: false,
          followsGranularity: false,
        };
      case "dashboardWidgets.create":
        created.push(call.input as Written);
        return { id: "made-1" };
      default:
        return NO_PROCEDURES(call);
    }
  };
  const host = new StubAnalyticsHost({
    userId: ME,
    flags: { release_dashboards: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    route: { params: { dashboardId: "board-1" }, query: { editWidget: target } },
  });
  const { queryClient } = renderDashboards({ element: <DashboardBoardScreen />, host, answer });
  /** Saves another Data from, as a change sent to the API does, and has the page read it. */
  const saveDataFrom = (next: DashboardDataFrom) =>
    act(async () => {
      saved = next;
      await queryClient.invalidateQueries();
    });
  return { runs, created, saveDataFrom, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** The open editor, on its Queries tab. */
async function editorOnQueries(user: ReturnType<typeof userEvent.setup>) {
  const tab = await screen.findByRole("tab", { name: /^Queries/ });
  await user.click(tab);
  const drawer = tab.closest<HTMLElement>('[role="dialog"]');
  if (!drawer) throw new Error("the editor did not open");
  return within(drawer);
}

/** A promise the test settles when it chooses. */
function held<Value>() {
  let release: (value: Value) => void = () => void 0;
  const promise = new Promise<Value>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

afterEach(cleanup);

describe("the editor on a dashboard whose saved Data from I can't use", () => {
  /** @scenario "The editor never previews a project the widget would not read" */
  it("runs nothing for a widget naming no project, and says why", async () => {
    const { runs, user } = openEditorOn({ dataFrom: COLLEAGUES_AGENTS });
    const editor = await editorOnQueries(user);

    expect(editor.getByTestId("widget-data-refused")).toHaveTextContent(
      "This widget uses someone else's coding agents, which only they can read",
    );
    expect(editor.queryByTestId("sandboxed-frame")).toBeNull();
    expect(editor.getByTestId("query-projects")).toHaveTextContent(
      "Not run: this query reads someone else's coding agents, which only they can read",
    );

    await user.click(editor.getByRole("button", { name: "Run" }));

    expect(await editor.findByText(/Add a project to it to run it/)).toBeInTheDocument();
    expect(runs).toEqual([]);
  });

  /** @scenario "With saved data I can't use, I pick the project before adding a widget" */
  it("asks for a new widget's project first, then previews and saves the one picked", async () => {
    const { runs, created, user } = openEditorOn({ dataFrom: COLLEAGUES_AGENTS, target: "new" });
    const dialog = within(await screen.findByRole("dialog", { name: "New widget" }));
    const picker = await dialog.findByRole("combobox", { name: "Project" });
    await within(picker).findByRole("option", { name: OPS.name });

    expect(picker).toHaveDisplayValue("Pick a project");
    expect(screen.queryByRole("tab", { name: /^Queries/ })).toBeNull();
    expect(runs).toEqual([]);

    await user.selectOptions(picker, OPS.name);
    await user.click(dialog.getByRole("button", { name: "Continue" }));
    const editor = await editorOnQueries(user);

    expect(await editor.findByRole("button", { name: `Remove ${OPS.name}` })).toBeInTheDocument();
    await waitFor(() => expect(runs).toEqual([[OPS.id]]));
    await user.click(editor.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]?.queries.map(({ projects }) => projects)).toEqual([[OPS.id]]);
  });

  /** @scenario "With saved data I can't use, I pick the project before adding a widget" */
  it("keeps an open draft when the source stops being usable", async () => {
    const { saveDataFrom, user } = openEditorOn({
      dataFrom: { kind: "project", projectId: OPS.id },
      target: "new",
    });
    const editor = await editorOnQueries(user);

    await saveDataFrom(COLLEAGUES_AGENTS);

    expect(await editor.findByTestId("widget-data-refused")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });
});

describe("the editor while what the dashboard reads is still being read", () => {
  /** @scenario "The editor never previews a project the widget would not read" */
  it.each(["w-1", "new"] as const)("waits, then previews it (%s)", async (target) => {
    const { promise, release } = held<void>();
    const { runs } = openEditorOn({
      dataFrom: { kind: "coding-agents", userId: ME },
      target,
      myData: promise,
    });

    expect(await screen.findByRole("status", { name: LOADING })).toBeInTheDocument();
    expect(screen.queryByTestId("sandboxed-frame")).toBeNull();
    expect(runs).toEqual([]);
    release();

    await waitFor(() => expect(runs.length).toBeGreaterThan(0));
    expect(runs.every((projects) => projects?.join() === MY_AGENTS)).toBe(true);
    expect(screen.queryByRole("status", { name: LOADING })).toBeNull();
  });

  /** @scenario "The editor never previews a project the widget would not read" */
  it("draws the preview again when what the dashboard reads changes", async () => {
    const { saveDataFrom, user } = openEditorOn({
      dataFrom: { kind: "project", projectId: OPS.id },
    });
    const editor = await editorOnQueries(user);
    const before = editor.getByTestId("sandboxed-frame");

    await saveDataFrom({ kind: "project", projectId: IN_VIEW.id });

    await waitFor(() => expect(editor.getByTestId("sandboxed-frame")).not.toBe(before));
  });
});

describe("the projects row on a dashboard with a saved Data from", () => {
  const dataFrom: DashboardDataFrom = { kind: "project", projectId: OPS.id };

  /** @scenario "The editor says when a query follows the dashboard's saved data" */
  it("says it is loading, never a project I can't see, then names the saved data", async () => {
    const { promise, release } = held<readonly (typeof OPS)[]>();
    const { user } = openEditorOn({ dataFrom, readable: promise });
    const row = (await editorOnQueries(user)).getByTestId("query-projects");

    expect(row).toHaveTextContent(`${LOADING}…`);
    expect(row).not.toHaveTextContent("can't see");
    release([IN_VIEW, OPS]);

    await waitFor(() => expect(row).toHaveTextContent("Ops (this dashboard's saved data)"));
  });

  /** @scenario "The editor says when a query follows the dashboard's saved data" */
  it("does not call a named project unreadable while my projects are being read", async () => {
    const { promise, release } = held<readonly (typeof OPS)[]>();
    const { user } = openEditorOn({ dataFrom, widget: widgetNaming([OPS.id]), readable: promise });
    const row = (await editorOnQueries(user)).getByTestId("query-projects");

    expect(row).toHaveTextContent("Loading project names…");
    expect(row).not.toHaveTextContent("can't read");
    release([IN_VIEW, OPS]);

    expect(await within(row).findByRole("button", { name: "Remove Ops" })).toBeInTheDocument();
  });

  /** @scenario "The editor says when a query follows the dashboard's saved data" */
  it("says the name didn't load when my projects can't be read", async () => {
    const readable = Promise.reject(new UiProcedureRefusal("internal", 500));
    readable.catch(() => void 0);
    const { user } = openEditorOn({ dataFrom, readable });
    const row = (await editorOnQueries(user)).getByTestId("query-projects");

    await waitFor(() =>
      expect(row).toHaveTextContent(
        "a project whose name didn't load (this dashboard's saved data)",
      ),
    );
  });
});
