/**
 * @vitest-environment jsdom
 * Adding and editing widgets on a board whose Data from is a combined project, which has no data
 * to preview: nothing offers it, an address naming it opens nothing, and the picker stays.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardDataFrom } from "@langwatch/dashboard-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import {
  HOME_BOARD,
  NO_PROCEDURES,
  RecordingUiAnalytics,
  renderDashboards,
  withAnalytics,
} from "./render-dashboards.test-helpers.tsx";

const WIDGET = {
  id: "widget-1",
  dashboardId: "board-1",
  name: "Agent sessions",
  graph: { version: 1, code: "export default () => null;", queries: [] },
  gridColumn: 0,
  gridRow: 0,
  colSpan: 4,
  rowSpan: 3,
};
const OPS = { id: "ops", name: "Ops", slug: "ops" };
const ON_COMBINED = {
  dataFrom: { kind: "project", projectId: "combined" },
  dataFromAggregateName: "All shops",
} as const;
const NOTICE = "Pick one project";
const NO_PICKER_NOTICE = "This dashboard can't show a combined project";

/** Opens my board, which I may edit, at an address carrying `query`. */
function openBoard({
  reads,
  widgets = [WIDGET],
  query = {},
  organizationArea = Promise.resolve(true),
}: {
  reads: { dataFrom: DashboardDataFrom; dataFromAggregateName?: string };
  widgets?: readonly unknown[];
  query?: Readonly<Record<string, string | undefined>>;
  /** Whether the organization area, which brings the picker, is on, once that is known. */
  organizationArea?: Promise<boolean>;
}) {
  const board = {
    ...HOME_BOARD,
    ...reads,
    id: "board-1",
    name: "Agent health",
    description: null,
    createdById: "user-1",
    isStarred: false,
    updatedAt: "2026-12-09T10:00:00.000Z",
  };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([board]);
      case "boards.listStarred":
        return Promise.resolve([]);
      case "dashboardWidgets.list":
        return Promise.resolve(widgets);
      case "featureFlag.isEnabledForEachOrganization":
        return organizationArea.then((isOn) => ({ enabledByOrganizationId: { "org-1": isOn } }));
      case "analytics.lwql.readableProjects":
        return Promise.resolve({ projects: [OPS] });
      case "boards.dataFromSources":
        return Promise.resolve({ projects: [OPS], gateway: false, governance: false });
      default:
        return NO_PROCEDURES(call);
    }
  };
  const host = new StubAnalyticsHost({
    flags: { release_dashboards: true },
    route: { params: { dashboardId: "board-1" }, query },
  });
  const tracked = new RecordingUiAnalytics();
  renderDashboards({ element: withAnalytics(<DashboardBoardScreen />, tracked), host, answer });
  /** Settles once the board has loaded its widgets, so an editor's address could find its own. */
  const loaded = () =>
    waitFor(() => expect(tracked.events.map(({ action }) => action)).toContain("viewed"));
  return { loaded, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

afterEach(cleanup);

describe("widgets on a board already on a combined project", () => {
  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("offers no way to add one, and keeps the Data from picker", async () => {
    const { loaded, user } = openBoard({ reads: ON_COMBINED });

    expect(await screen.findByText(NOTICE)).toBeVisible();
    await loaded();
    expect(screen.queryByRole("button", { name: "Add a widget" })).toBeNull();
    // The ask bar opens "Add a widget" too.
    expect(screen.queryByRole("button", { name: "What do you want to know?" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /^Data from / }));
    const list = await screen.findByRole("group", { name: "Data from" });
    expect(await within(list).findByRole("button", { name: OPS.name })).toBeVisible();
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it.each([
    ["Add a widget", { addBlock: "open" }],
    ["the editor on a new widget", { editWidget: "new" }],
    ["the editor on a stored widget", { editWidget: WIDGET.id }],
  ])("opens nothing at an address naming %s", async (_opened, query) => {
    const { loaded } = openBoard({ reads: ON_COMBINED, query });

    expect(await screen.findByText(NOTICE)).toBeVisible();
    await loaded();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  /** @scenario "A board already on a combined project says so in place of its charts" */
  it("opens Add a widget at that address on an ordinary project's board", async () => {
    const reads = { dataFrom: { kind: "project", projectId: OPS.id } } as const;
    openBoard({ reads, widgets: [], query: { addBlock: "open" } });

    expect(await screen.findByRole("dialog", { name: "Add a widget" })).toBeInTheDocument();
  });

  /** @scenario "A board on a combined project waits to know if Data from can be changed" */
  it("shows no notice until it is known whether the picker is there", async () => {
    let answerArea: (isOn: boolean) => void = () => void 0;
    const organizationArea = new Promise<boolean>((resolve) => {
      answerArea = resolve;
    });
    const { loaded } = openBoard({ reads: ON_COMBINED, organizationArea });

    await loaded();
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.queryByText(NO_PICKER_NOTICE)).toBeNull();

    answerArea(true);
    expect(await screen.findByText(NOTICE)).toBeVisible();
    expect(screen.queryByText(NO_PICKER_NOTICE)).toBeNull();
  });

  /** @scenario "A board on a combined project says when Data from can't be changed" */
  it("tells an editor the change isn't available with the organization area off", async () => {
    openBoard({ reads: ON_COMBINED, organizationArea: Promise.resolve(false) });

    expect(await screen.findByText(NO_PICKER_NOTICE)).toBeVisible();
    expect(
      screen.getByText(
        "This dashboard is set to All shops, which combines several projects. Changing Data from isn't available for your organization right now.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Change data" })).toBeNull();
  });
});
