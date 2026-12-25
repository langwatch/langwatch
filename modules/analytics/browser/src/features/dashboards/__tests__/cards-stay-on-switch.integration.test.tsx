/**
 * @vitest-environment jsdom
 * Coming back to a dashboard: a card draws its last answer at once while its query runs again,
 * never the answer to another question, and never one its reader was since refused. The real
 * card, executor, query cache and transport run; only the sandboxed frame is stood in for.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */

import type { ChartQueryResult } from "@langwatch/analytics-contract/chart-frame-protocol";
import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { frame } = vi.hoisted(() => ({ frame: { acceptsEarlier: true } }));

// Asks its one query as `useChartQuery` does on load, and draws the rows it is handed.
vi.mock("../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: function StandInFrame(props: SandboxedChartFrameProps) {
    const [rows, setRows] = useState("");
    useEffect(() => {
      const run = new AbortController();
      const query = { queryName: "turns", params: {} };
      const draw = (result: ChartQueryResult) => setRows(JSON.stringify(result.rows));
      const earlier = props.answerEarly?.({ ...query, acceptsEarlier: frame.acceptsEarlier });
      if (earlier) draw(earlier);
      props
        .executeQuery({ ...query, signal: run.signal })
        .then(draw)
        .catch(() => void 0);
      return () => run.abort();
      // One frame asks once, as mounted.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div>
        <p data-testid="drawn-rows">{rows}</p>
        {props.cover}
      </div>
    );
  },
}));

import { StubAnalyticsHost } from "../../../testing.tsx";
import { BoardDataFromContext } from "../../dashboard-widget/behavior/use-dashboard-widget-executor.ts";
import { DashboardWidgetFrameOverWindow } from "../../dashboard-widget/ui/sections/dashboard-widget-frame.tsx";
import type { SandboxedChartFrameProps } from "../../dashboard-widget/ui/sections/sandboxed-chart-frame.tsx";
import type { BoardPeriod } from "../model/board-period.ts";
import type { BoardWidget } from "../model/board-widgets.ts";
import { BoardWidgetCard } from "../ui/sections/board-widget-card.tsx";
import { renderDashboards } from "./render-dashboards.test-helpers.tsx";

const PERIOD: BoardPeriod = {
  periodStart: Date.UTC(2026, 9, 1),
  periodEnd: Date.UTC(2026, 9, 31),
  granularitySeconds: 86_400,
};
const PARAMETER = { name: "team", type: "string", default: "search" } as const;
const QUERY: DashboardWidgetQuery = {
  name: "turns",
  sql: "SELECT count() AS n FROM traces WHERE TraceName = {team:String}",
  parameters: [PARAMETER],
};

/** What the reader has open: one dashboard of one card, and all that card's query depends on. */
interface View {
  readonly dashboardId: string;
  readonly projectId: string;
  readonly periodKey: string;
  readonly period: BoardPeriod;
  readonly query: DashboardWidgetQuery;
  readonly dataFrom?: readonly string[];
}

const A: View = {
  dashboardId: "board-a",
  projectId: "proj-1",
  periodKey: "30d:auto",
  period: PERIOD,
  query: QUERY,
};
const B: View = { ...A, dashboardId: "board-b", query: { ...QUERY, sql: "SELECT 2 AS n" } };

const widgetOf = ({ dashboardId, query }: View): BoardWidget => ({
  id: `widget-of-${dashboardId}`,
  name: "Langy requests",
  definition: {
    version: 1,
    code: "export default function Widget() { return null; }",
    queries: [query],
  },
  placement: { graphId: "w-1", gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 4 },
});

/** One query run the server has yet to answer. */
interface OpenRun {
  readonly answer: (rows: readonly Record<string, unknown>[]) => void;
  readonly refuse: (error: UiProcedureRefusal) => void;
}

/** The reader's dashboard as a stored card draws it. */
function StoredCard({ view }: { view: View }) {
  const { dashboardId, projectId, periodKey, period, dataFrom } = view;
  return (
    <BoardDataFromContext.Provider
      value={dataFrom && { projects: [...dataFrom], isEverything: false }}
    >
      <BoardWidgetCard
        key={dashboardId}
        widget={widgetOf(view)}
        projectId={projectId}
        projectSlug="test-project"
        dashboardId={dashboardId}
        boardName={dashboardId}
        period={period}
        periodKey={periodKey}
        isWriting={false}
      />
    </BoardDataFromContext.Provider>
  );
}

/** The frame alone, as a From LangWatch card draws it: nothing above it is keyed by project. */
function BareFrame({ view }: { view: View }) {
  const { id, definition } = widgetOf(view);
  return (
    <DashboardWidgetFrameOverWindow
      id={id}
      graph={definition}
      projectId={view.projectId}
      projectSlug="test-project"
      maxHeight={300}
      timeWindow={{ start: view.period.periodStart, end: view.period.periodEnd }}
      granularitySeconds={view.period.granularitySeconds}
      periodKey={view.periodKey}
    />
  );
}

/** Opens dashboard A; `go` moves the reader, and each query run waits to be settled. */
function openDashboards({ Card = StoredCard }: { Card?: typeof StoredCard } = {}) {
  const runs: OpenRun[] = [];
  const reader = { userId: "user-1" };
  const route: { go: (view: View) => void } = { go: () => void 0 };

  function OpenBoard() {
    const [view, setView] = useState(A);
    useEffect(() => {
      route.go = setView;
    }, []);
    return <Card view={view} />;
  }

  const answer = (call: UiProcedureCall): Promise<unknown> => {
    if (call.path !== "analytics.lwql.query") {
      return Promise.reject(new Error(`No test answer for ${call.path}`));
    }
    return new Promise((resolve, reject) => {
      runs.push({
        refuse: reject,
        answer: (rows) =>
          resolve({
            columns: [{ name: "n", type: "UInt64" }],
            rows,
            statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: rows.length },
            diagnostics: [],
            followsTimeWindow: true,
            followsGranularity: true,
          }),
      });
    });
  };
  const host = new StubAnalyticsHost({
    get userId() {
      return reader.userId;
    },
  });
  renderDashboards({ element: <OpenBoard />, host, answer });

  /** The nth run, once the card has sent it. */
  const run = async (n: number) => {
    await waitFor(() => expect(runs).toHaveLength(n));
    return runs[n - 1]!;
  };
  return {
    reader,
    run,
    go: (view: View) => act(() => route.go(view)),
    /** Dashboard A has answered with `{ n: 1 }` and the reader has since left it for B. */
    async leaveAForB() {
      (await run(1)).answer([{ n: 1 }]);
      await screen.findByText('[{"n":1}]');
      act(() => route.go(B));
      (await run(2)).answer([{ n: 22 }]);
      await screen.findByText('[{"n":22}]');
    },
  };
}

const drawnRows = () => screen.getByTestId("drawn-rows").textContent;
const skeleton = () => document.querySelector('[data-widget-state="loading"]');

afterEach(() => {
  cleanup();
  frame.acceptsEarlier = true;
});

describe("given a card whose query answered before its reader opened another dashboard", () => {
  describe("when the reader comes back", () => {
    /** @scenario "A card shows its last answer at once when its reader comes back" */
    it("draws the earlier rows at once, marked as updating, then the new ones", async () => {
      const boards = openDashboards();
      await boards.leaveAForB();

      boards.go(A);

      expect(drawnRows()).toBe('[{"n":1}]');
      expect(skeleton()).toBeNull();
      expect(screen.getByText(/^Showing data from .* · updating$/)).toBeTruthy();

      (await boards.run(3)).answer([{ n: 2 }]);
      await screen.findByText('[{"n":2}]');
      expect(screen.queryByText(/updating/)).toBeNull();
    });

    /** @scenario "A card shows its last answer at once when its reader comes back" */
    it("draws them after a refresh of the same period moved its end", async () => {
      const boards = openDashboards();
      await boards.leaveAForB();

      const later = { ...PERIOD, periodEnd: PERIOD.periodEnd + 60_000 };
      boards.go({ ...A, period: later });

      expect(drawnRows()).toBe('[{"n":1}]');
    });

    /** @scenario "A widget that takes no earlier answer shows its skeleton" */
    it("shows the skeleton for a widget whose code takes no earlier answer", async () => {
      const boards = openDashboards();
      await boards.leaveAForB();
      frame.acceptsEarlier = false;

      boards.go(A);

      expect(drawnRows()).toBe("");
      expect(skeleton()).not.toBeNull();
      expect(screen.queryByText(/updating/i)).toBeNull();
    });
  });

  describe("when the reader comes back to another question", () => {
    /** @scenario "A card never shows the answer to another question" */
    it.each<[string, Partial<View>]>([
      ["another project", { projectId: "proj-2" }],
      ["another Data from", { dataFrom: ["proj-ops"] }],
      ["another period", { periodKey: "7d:auto" }],
      ["another step", { periodKey: "30d:1h", period: { ...PERIOD, granularitySeconds: 3_600 } }],
      ["a changed query", { query: { ...QUERY, sql: "SELECT 3 AS n" } }],
      [
        "a changed parameter",
        { query: { ...QUERY, parameters: [{ ...PARAMETER, default: "support" }] } },
      ],
    ])("shows the skeleton and no earlier rows for %s", async (_what, change) => {
      const boards = openDashboards();
      await boards.leaveAForB();

      boards.go({ ...A, ...change });

      expect(drawnRows()).toBe("");
      expect(skeleton()).not.toBeNull();
      expect(screen.queryByText(/updating/i)).toBeNull();
    });

    /** @scenario "A card never shows the answer to another question" */
    it("shows no earlier rows to another person on the same page", async () => {
      const boards = openDashboards();
      await boards.leaveAForB();
      boards.reader.userId = "user-2";

      boards.go(A);

      expect(drawnRows()).toBe("");
      expect(skeleton()).not.toBeNull();
    });
  });

  describe("when the server refuses the reader on their return", () => {
    /** @scenario "An earlier answer goes once the server refuses its reader" */
    it.each([
      ["a 403", new UiProcedureRefusal("permission_denied", 403)],
      ["an ended session", new UiProcedureRefusal("unauthorized", 401)],
      ["a project they cannot read", new UiProcedureRefusal("project_not_found", 404)],
      [
        "figures hidden for their role",
        new UiProcedureRefusal("lwql_not_permitted", 400, {
          violations: [{ code: "GATED_COLUMN", missingGates: ["cost:view"] }],
        }),
      ],
    ])("takes the rows off the card for %s, on this visit and the next", async (_why, refusal) => {
      const boards = openDashboards();
      await boards.leaveAForB();
      boards.go(A);
      expect(drawnRows()).toBe('[{"n":1}]');

      (await boards.run(3)).refuse(refusal);

      await screen.findByTestId("widget-state-face");
      expect(screen.getByTestId("drawn-rows").closest('[aria-hidden="true"]')).not.toBeNull();
      expect(screen.queryByText(/Showing data from|couldn't refresh/)).toBeNull();

      boards.go(B);
      boards.go(A);
      expect(drawnRows()).toBe("");
      expect(skeleton()).not.toBeNull();
    });
  });

  describe("when the query fails for another reason on their return", () => {
    /** @scenario "A failed refresh of an earlier answer keeps it and says so" */
    it("keeps the rows and says they couldn't be refreshed", async () => {
      const boards = openDashboards();
      await boards.leaveAForB();
      boards.go(A);

      (await boards.run(3)).refuse(new UiProcedureRefusal("query_timeout", 504));

      await screen.findByText(/^From .* · couldn't refresh$/);
      expect(drawnRows()).toBe('[{"n":1}]');
      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });
});

describe("given a card whose query answered in one project", () => {
  describe("when the same card reads another project", () => {
    /** @scenario "Another project under the same card starts it over" */
    it("starts over, with none of the first project's rows", async () => {
      const boards = openDashboards({ Card: BareFrame });
      (await boards.run(1)).answer([{ n: 1 }]);
      await screen.findByText('[{"n":1}]');

      boards.go({ ...A, projectId: "proj-2" });

      expect(drawnRows()).toBe("");
      expect(skeleton()).not.toBeNull();
    });
  });
});
