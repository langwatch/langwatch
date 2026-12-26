/**
 * @vitest-environment jsdom
 * Leaving a board right after adding a widget. The add and the page change are both React
 * transitions, which run only once the board stops asking for urgent renders.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { PICKER_QUESTIONS, pickerWidgets } from "@langwatch/analytics-catalogue";
import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import { Toaster, toaster } from "@langwatch/design-system/toaster";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { startTransition, use, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { pendingCardDrawn, stillDrawing } = vi.hoisted(() => ({
  pendingCardDrawn: vi.fn(),
  stillDrawing: new Promise<never>(() => undefined),
}));

// The card shown before its widget is stored never finishes drawing, as on a board busy with
// many charts, so the transition that adds it is still pending when the store lands.
vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: ({ dashboardContext }: SandboxedChartFrameProps) => {
    if (dashboardContext.widgetId?.startsWith("pending-")) {
      pendingCardDrawn();
      use(stillDrawing);
    }
    return <div data-testid="sandboxed-frame" />;
  },
}));

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import DashboardBoardScreen from "../ui/sections/dashboard-board.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const BOARD = {
  ...HOME_BOARD,
  id: "board-1",
  name: "Weekly review",
  description: null,
  createdById: "user-1",
  isStarred: false,
  updatedAt: new Date("2026-01-01"),
};
const TRAFFIC = PICKER_QUESTIONS.find(({ id }) => id === "traffic")!;
const TRAFFIC_WIDGET = pickerWidgets(TRAFFIC.id)[0]!.name;

const storedWidget = ({
  id,
  name,
  graph,
  gridRow,
}: {
  id: string;
  name: string;
  graph: object;
  gridRow: number;
}) => ({ id, name, graph, gridRow, dashboardId: BOARD.id, gridColumn: 0, colSpan: 4, rowSpan: 3 });

/** One board with one widget; a new widget is stored only once `store` is called. */
function boardServer() {
  const widgets = [
    storedWidget({
      id: "w-1",
      name: "Volume",
      graph: {
        version: 1,
        code: "export default function Widget() { return null; }",
        queries: [{ name: "main", sql: "SELECT 1" }],
      },
      gridRow: 0,
    }),
  ];
  let store = () => {};
  const storing = new Promise<void>((resolve) => {
    store = resolve;
  });
  const create = async (input: unknown) => {
    await storing;
    const { name, code, queries } = input as { name: string; code: string; queries: object[] };
    const id = `w-${widgets.length + 1}`;
    const gridRow = widgets.length * 3;
    widgets.push(storedWidget({ id, name, graph: { version: 1, code, queries }, gridRow }));
    return { id };
  };
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    switch (call.path) {
      case "boards.getAll":
        return Promise.resolve([{ ...BOARD }]);
      case "boards.listStarred":
        return Promise.resolve([]);
      case "dashboardWidgets.list":
        return Promise.resolve(structuredClone(widgets));
      case "dashboardWidgets.create":
        return create(call.input);
      case "dashboardWidgets.batchUpdateLayouts":
        return Promise.resolve({ success: true });
      case "analytics.lwql.readableProjects":
        return Promise.resolve({ projects: [{ id: HOME_BOARD.projectId, name: "Test Project" }] });
      default:
        return NO_PROCEDURES(call);
    }
  };
  return { answer, store: () => store() };
}

/** The board and another product's page, under the toasts; like the router's, a transition. */
function Pages() {
  const [isOnBoard, setOnBoard] = useState(true);
  return (
    <>
      <button type="button" onClick={() => startTransition(() => setOnBoard(false))}>
        Go to Gateway
      </button>
      {isOnBoard ? <DashboardBoardScreen /> : <p>Gateway home</p>}
      <Toaster />
    </>
  );
}

/** Long enough for the first draw of the board and its picker on a loaded machine. */
const DRAWS = { timeout: 5_000 };

// By its title, not its menu button: a role query works out the name of every row in the open
// picker on each look, which can use up the whole wait before the card is drawn.
const CARD_TITLE = { selector: '[data-testid="widget-card-title"]' };
const cardOf = (name: string) => screen.findByText(name, CARD_TITLE, DRAWS);

afterEach(() => {
  cleanup();
  toaster.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("given a board on which I just added a widget", () => {
  describe("when I switch to another product", () => {
    /** @scenario "After adding a widget, switching product shows the new page" */
    it("shows the new page in place of the board", async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const server = boardServer();
      renderDashboards({
        element: <Pages />,
        host: new StubAnalyticsHost({
          flags: { release_dashboards: true },
          permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
          route: { params: { dashboardId: BOARD.id }, query: { addBlock: "open" } },
        }),
        answer: server.answer,
      });
      await cardOf("Volume");
      const picker = within(await screen.findByRole("dialog", { name: "Add a widget" }));
      await user.click(picker.getByText(TRAFFIC.question));
      await waitFor(() => expect(pendingCardDrawn).toHaveBeenCalled(), DRAWS);

      // From here React schedules as in a browser: `act` would run renders until none is left.
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
      server.store();
      await cardOf(TRAFFIC_WIDGET);
      // The card can show before the add is over; the board could only get stuck from then on.
      await screen.findByText("Widget added", undefined, DRAWS);
      screen.getByText("Go to Gateway").click();

      expect(await screen.findByText("Gateway home", undefined, DRAWS)).toBeInTheDocument();
      expect(screen.queryByText("Volume", CARD_TITLE)).toBeNull();
    });
  });
});
