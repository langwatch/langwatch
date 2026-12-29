/**
 * @vitest-environment jsdom
 * A colleague on a dashboard whose saved Data from is my coding agents. The frame is stood in for.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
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

const COLLEAGUE = "user-colleague";
const SHARED = {
  ...HOME_BOARD,
  id: "board-1",
  name: "Agent health",
  description: null,
  createdById: "user-1",
  scope: "ORGANIZATION",
  dataFrom: { kind: "coding-agents", userId: "user-1" },
  isStarred: false,
  updatedAt: "2026-12-09T10:00:00.000Z",
};
const PARTIAL_TITLE = "You can't read some of this dashboard's data";
const WHOLE_TITLE = "You can't read this dashboard's data";
const CARD_REFUSAL =
  "This widget uses someone else's coding agents, which only they can read, so none of it is shown.";

/** Runs the widget's `main` query once on load, and draws the projects it read. */
function FrameStandIn({ executeQuery }: SandboxedChartFrameProps) {
  const [runOnLoad] = useState(() => executeQuery);
  const [read, setRead] = useState<string>();
  useEffect(() => {
    const { signal } = new AbortController();
    runOnLoad({ queryName: "main", params: {}, signal })
      .then((answer) => setRead(String(answer.rows[0]?.read)))
      .catch(() => void 0);
  }, [runOnLoad]);
  return read === void 0 ? null : <p>{`read ${read}`}</p>;
}

/** A stored widget with a query for each list, the first named `main`; undefined names none. */
const widget = ({
  name,
  row,
  reads,
}: {
  name: string;
  row: number;
  reads: readonly (string[] | undefined)[];
}) => ({
  id: `widget-${row}`,
  dashboardId: SHARED.id,
  name,
  graph: {
    version: 1,
    code: "export default () => null;",
    queries: reads.map((projects, index) => ({
      name: index === 0 ? "main" : `other${index}`,
      sql: `SELECT ${row}`,
      ...(projects ? { projects } : {}),
    })),
  },
  gridColumn: 0,
  gridRow: row * 3,
  colSpan: 4,
  rowSpan: 3,
});
const OPS_ERRORS = widget({ name: "Ops errors", row: 1, reads: [["ops"]] });
const SESSIONS = widget({ name: "Agent sessions", row: 2, reads: [undefined] });
const COMPARED = widget({ name: "Ops beside agents", row: 3, reads: [["ops"], undefined] });

/** Opens the shared dashboard as the colleague, who reads "Ops" unless the server refuses it. */
function openAsColleague({
  widgets,
  refusesRuns = false,
}: {
  widgets: readonly ReturnType<typeof widget>[];
  refusesRuns?: boolean;
}) {
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    calls.push(call);
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([SHARED]);
      case "boards.listStarred":
        return Promise.resolve([]);
      case "dashboardWidgets.list":
        return Promise.resolve(widgets);
      case "featureFlag.isEnabledForEachOrganization":
        return Promise.resolve({ enabledByOrganizationId: { "org-1": true } });
      case "analytics.lwql.readableProjects":
        return Promise.resolve({ projects: [{ id: "ops", name: "Ops", slug: "ops" }] });
      case "analytics.lwql.query": {
        if (refusesRuns) return Promise.reject(new UiProcedureRefusal("project_not_found", 404));
        const { projects = [] } = call.input as { projects?: string[] };
        return Promise.resolve({
          columns: [{ name: "read", type: "String" }],
          rows: [{ read: projects.join(" ") }],
          statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1, rowsReturned: 1 },
          diagnostics: [],
          followsTimeWindow: false,
          followsGranularity: false,
        });
      }
      case "boards.createAtScope":
        return Promise.resolve({ ...SHARED, id: "copy-1", name: "Agent health copy" });
      case "dashboardWidgets.create":
        return Promise.resolve({ id: "copy-widget" });
      case "boards.update":
      case "dashboardWidgets.batchUpdateLayouts":
        return Promise.resolve({ success: true });
      default:
        return NO_PROCEDURES(call);
    }
  };
  const host = new StubAnalyticsHost({
    userId: COLLEAGUE,
    flags: { release_dashboards: true },
    permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
    route: { params: { dashboardId: SHARED.id }, query: {} },
  });
  renderDashboards({ element: <DashboardBoardScreen />, host, answer });
  const inputsTo = (path: string) =>
    calls.filter((call) => call.path === path).map(({ input }) => input);
  return { host, inputsTo, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

afterEach(cleanup);

describe("a dashboard whose saved Data from I can't read", () => {
  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it("runs the widget naming its project alone, and refuses the others whole", async () => {
    const { inputsTo } = openAsColleague({ widgets: [OPS_ERRORS, SESSIONS, COMPARED] });

    expect(await screen.findByText("read ops")).toBeVisible();
    expect(screen.getAllByText(CARD_REFUSAL)).toHaveLength(2);
    expect(screen.getByText(PARTIAL_TITLE)).toBeVisible();
    expect(inputsTo("analytics.lwql.query")).toEqual([
      expect.objectContaining({ sql: "SELECT 1", projects: ["ops"] }),
    ]);
    await waitFor(() =>
      expect(screen.getByTestId("widget-card-footer")).toHaveTextContent("Project: Ops"),
    );
  });

  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it("offers no edit, export or report on a refused widget", async () => {
    const { user } = openAsColleague({ widgets: [OPS_ERRORS, SESSIONS] });
    await screen.findByText(CARD_REFUSAL);

    await user.click(screen.getByRole("button", { name: `Actions for ${SESSIONS.name}` }));

    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Copy widget id" })).toBeVisible();
    expect(menu.queryByRole("menuitem", { name: /Edit|Export|report|alert/ })).toBeNull();
  });

  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it("shows no notice where every widget names its projects", async () => {
    openAsColleague({ widgets: [OPS_ERRORS] });

    expect(await screen.findByText("read ops")).toBeVisible();
    expect(screen.queryByText(PARTIAL_TITLE)).toBeNull();
    expect(screen.queryByText(WHOLE_TITLE)).toBeNull();
  });

  /** @scenario "A saved Data from I cannot read refuses only the widgets that use it" */
  it("leaves a named project to the server, and shows its refusal on that card", async () => {
    openAsColleague({ widgets: [OPS_ERRORS], refusesRuns: true });

    expect(await screen.findByText("You can't read a project this widget uses")).toBeVisible();
    expect(screen.queryByText("read ops")).toBeNull();
  });

  /** @scenario "A copy keeps the projects its widgets name" */
  it('drops every named project from a "Duplicate with my data" copy', async () => {
    const { host, inputsTo, user } = openAsColleague({ widgets: [OPS_ERRORS, SESSIONS] });

    await user.click(await screen.findByRole("button", { name: "Duplicate with my data" }));

    await waitFor(() => expect(host.navigations).toHaveLength(1));
    expect(inputsTo("boards.createAtScope")).toEqual([
      expect.objectContaining({
        scope: "PRIVATE",
        dataFrom: { kind: "coding-agents", userId: COLLEAGUE },
      }),
    ]);
    expect(inputsTo("dashboardWidgets.create")).toEqual([
      expect.objectContaining({ queries: [{ name: "main", sql: "SELECT 1" }] }),
      expect.objectContaining({ queries: [{ name: "main", sql: "SELECT 2" }] }),
    ]);
  });
});
