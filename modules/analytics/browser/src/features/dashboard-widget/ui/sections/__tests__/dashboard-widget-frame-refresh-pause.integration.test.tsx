// @vitest-environment jsdom
/**
 * A board widget refused for memory on three refreshes in a row stops following auto-refresh:
 * its frame is told of no later tick, so its queries are not sent again, until the member asks.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { lwqlQuery, frameProps } = vi.hoisted(() => ({
  lwqlQuery: vi.fn(),
  frameProps: vi.fn<(props: SandboxedChartFrameProps) => void>(),
}));

// The network edge: every query a widget runs is one analytics.lwql.query call.
vi.mock("../../../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    useUtils: () => ({ client: { analytics: { lwql: { query: { mutate: lwqlQuery } } } } }),
  },
}));

// jsdom cannot host the sandboxed iframe; the stand-in exposes what the host hands it.
vi.mock("../sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => {
    frameProps(props);
    return <div data-testid="sandboxed-frame">{props.cover}</div>;
  },
}));

import {
  DashboardRefetchIntervalContext,
  DashboardRefreshNowsContext,
} from "../../../../../behavior/use-dashboard-auto-refresh.ts";
import { AnalyticsHostProvider } from "../../../../../model/analytics-host.ts";
import { StubAnalyticsHost } from "../../../../../testing.tsx";
import { DashboardRefreshedAtContext } from "../../../../../ui/sections/use-dashboard-auto-refresh.ts";
import { DashboardWidgetFrameOverWindow } from "../dashboard-widget-frame.tsx";
import type { SandboxedChartFrameProps } from "../sandboxed-chart-frame.tsx";

const MINUTE = 60_000;
const DAY = 86_400_000;
const PAUSED = "Auto-refresh is paused for this widget.";

/** A refusal as the tRPC client throws it: the handled error rides in `data`. */
const handledError = (code: string, httpStatus: number) => ({
  message: code,
  data: { httpStatus, error: { code, httpStatus, fault: "customer" } },
});
const OUT_OF_MEMORY = handledError("query_memory_exceeded", 422);
const TIMED_OUT = handledError("query_timeout", 504);

const ANSWER = {
  columns: [],
  rows: [],
  statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 0 },
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: false,
};

const ONE_QUERY = {
  version: 1,
  code: "export default function Widget() { return null; }",
  queries: [{ name: "main", sql: "SELECT 1" }],
};
const TWO_QUERIES = {
  ...ONE_QUERY,
  queries: [...ONE_QUERY.queries, { name: "side", sql: "SELECT 2" }],
};

/** The board at refresh `tick`: the clock and a 24h window that re-ends at it. */
const boardAt = ({
  tick,
  graph = ONE_QUERY,
  periodKey = "24h:auto",
  refreshNows = 0,
  widgets = [{ id: "graph_1", graph }],
}: {
  tick: number;
  graph?: unknown;
  periodKey?: string;
  /** How many times the member clicked Refresh now. */
  refreshNows?: number;
  widgets?: { id: string; graph: unknown }[];
}) => (
  <AnalyticsHostProvider value={new StubAnalyticsHost()}>
    <DesignSystemProvider forcedTheme="light">
      <DashboardRefetchIntervalContext.Provider value={MINUTE}>
        <DashboardRefreshedAtContext.Provider value={tick * MINUTE}>
          <DashboardRefreshNowsContext.Provider value={refreshNows}>
            {widgets.map((widget) => (
              <DashboardWidgetFrameOverWindow
                key={widget.id}
                id={widget.id}
                graph={widget.graph}
                projectId="project_1"
                projectSlug="project"
                maxHeight={300}
                widgetName="Top asks"
                timeWindow={{ start: tick * MINUTE - DAY, end: tick * MINUTE }}
                granularitySeconds={3600}
                periodKey={periodKey}
              />
            ))}
          </DashboardRefreshNowsContext.Provider>
        </DashboardRefreshedAtContext.Provider>
      </DashboardRefetchIntervalContext.Provider>
    </DesignSystemProvider>
  </AnalyticsHostProvider>
);

function lastFrameProps(widgetId = "graph_1"): SandboxedChartFrameProps {
  const props = frameProps.mock.calls
    .map(([call]) => call)
    .findLast((call) => call.dashboardContext.widgetId === widgetId);
  if (!props) throw new Error("the frame never rendered");
  return props;
}

/** The window the widget's queries run over now, as the host hands it to the frame. */
function lastExecutorWindow(): { start: number; end: number } {
  return lastFrameProps().dashboardContext.timeWindow;
}

/** The frame runs `queryName` once, as it does on a context change; the executor answers. */
async function frameRuns(queryName = "main", widgetId = "graph_1") {
  await act(async () => {
    await lastFrameProps(widgetId)
      .executeQuery({ queryName, params: {}, signal: new AbortController().signal })
      .catch(() => undefined);
  });
}

/** The frame starts `queryName` and drops that run for a newer one before it answers. */
async function frameDropsRun(queryName = "main") {
  const run = new AbortController();
  await act(async () => {
    const answer = lastFrameProps().executeQuery({ queryName, params: {}, signal: run.signal });
    run.abort();
    await answer.catch(() => undefined);
  });
}

/** The query each statement belongs to, as the widgets below declare them. */
const QUERY_OF_SQL: Record<string, string> = {
  "SELECT 1": "main",
  "SELECT 2": "side",
  "SELECT 3": "other",
};

/** What each query answers over the network, in turn. */
function executorAnswers(answers: Record<string, (() => Promise<unknown>)[]>) {
  lwqlQuery.mockImplementation(({ sql }: { sql: string }) => {
    const next = answers[QUERY_OF_SQL[sql] ?? ""]?.shift();
    return next ? next() : Promise.reject(OUT_OF_MEMORY);
  });
}

const refused = () => Promise.reject(OUT_OF_MEMORY);
const timedOut = () => Promise.reject(TIMED_OUT);
const answered = () => Promise.resolve(ANSWER);

/** Mounts at tick 1 and lets the frame run `queryNames` at each of `ticks` refreshes. */
async function refreshThrough({
  ticks,
  queryNames = ["main"],
  graph = ONE_QUERY,
}: {
  ticks: number;
  queryNames?: string[];
  graph?: unknown;
}) {
  const view = render(boardAt({ tick: 1, graph }));
  for (let tick = 1; tick <= ticks; tick++) {
    if (tick > 1) view.rerender(boardAt({ tick, graph }));
    for (const name of queryNames) await frameRuns(name);
  }
  return view;
}

beforeEach(() => {
  executorAnswers({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("given a board widget on auto-refresh", () => {
  describe("when its query is refused for memory on three refreshes in a row", () => {
    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("tells its frame of no later refresh, so the query is not sent again", async () => {
      executorAnswers({ main: [refused, refused, refused] });
      const view = await refreshThrough({ ticks: 3 });
      const pausedContext = lastFrameProps().dashboardContext;

      view.rerender(boardAt({ tick: 4 }));

      expect(lastFrameProps().dashboardContext).toBe(pausedContext);
      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(3 * MINUTE);
      expect(lastExecutorWindow()).toEqual({ start: 3 * MINUTE - DAY, end: 3 * MINUTE });
    });

    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("says on the card that auto-refresh is paused for it", async () => {
      executorAnswers({ main: [refused, refused, refused] });
      await refreshThrough({ ticks: 3 });

      expect(screen.getByText(PAUSED)).toBeTruthy();
    });
  });

  describe("when another widget on the board answers at every refresh", () => {
    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("keeps that widget following the refresh while the refused one pauses", async () => {
      const healthy = { ...ONE_QUERY, queries: [{ name: "other", sql: "SELECT 3" }] };
      const widgets = [
        { id: "graph_1", graph: ONE_QUERY },
        { id: "graph_2", graph: healthy },
      ];
      executorAnswers({ main: [refused, refused, refused], other: [answered, answered, answered] });
      const view = render(boardAt({ tick: 1, widgets }));
      for (let tick = 1; tick <= 3; tick++) {
        if (tick > 1) view.rerender(boardAt({ tick, widgets }));
        await frameRuns("main", "graph_1");
        await frameRuns("other", "graph_2");
      }

      view.rerender(boardAt({ tick: 4, widgets }));

      expect(lastFrameProps("graph_1").dashboardContext.refreshedAt).toBe(3 * MINUTE);
      expect(lastFrameProps("graph_2").dashboardContext.refreshedAt).toBe(4 * MINUTE);
    });
  });

  describe("when its query answers at every refresh", () => {
    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("keeps following the refresh", async () => {
      executorAnswers({ main: [answered, answered, answered] });
      const view = await refreshThrough({ ticks: 3 });

      view.rerender(boardAt({ tick: 4 }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(4 * MINUTE);
      expect(lastExecutorWindow()).toEqual({ start: 4 * MINUTE - DAY, end: 4 * MINUTE });
      expect(screen.queryByText(PAUSED)).toBeNull();
    });
  });

  describe("when another failure comes between its memory refusals", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("starts the count over and keeps following the refresh", async () => {
      executorAnswers({ main: [refused, refused, timedOut, refused] });
      const view = await refreshThrough({ ticks: 4 });

      view.rerender(boardAt({ tick: 5 }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(5 * MINUTE);
    });
  });

  describe("when an answer comes between its memory refusals", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("starts the count over and keeps following the refresh", async () => {
      executorAnswers({ main: [refused, refused, answered, refused] });
      const view = await refreshThrough({ ticks: 4 });

      view.rerender(boardAt({ tick: 5 }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(5 * MINUTE);
    });
  });

  describe("when one of its two queries is refused for memory and the other answers", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("pauses once the refused query reaches three in a row", async () => {
      executorAnswers({
        main: [refused, refused, refused],
        side: [answered, answered, answered],
      });
      const view = await refreshThrough({
        ticks: 3,
        queryNames: ["main", "side"],
        graph: TWO_QUERIES,
      });

      view.rerender(boardAt({ tick: 4, graph: TWO_QUERIES }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(3 * MINUTE);
    });
  });
});

describe("given a board widget paused after three memory refusals", () => {
  describe("when an older run of its query answers after a newer one was refused", () => {
    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("stays paused", async () => {
      let answerOlderRun: (answer: unknown) => void = () => undefined;
      const olderRun = () =>
        new Promise((resolve) => {
          answerOlderRun = resolve;
        });
      executorAnswers({ main: [refused, refused, olderRun, refused] });
      await refreshThrough({ ticks: 2 });
      const older = lastFrameProps().executeQuery({
        queryName: "main",
        params: {},
        signal: new AbortController().signal,
      });
      await frameRuns();

      await act(async () => {
        answerOlderRun(ANSWER);
        await older;
      });

      expect(screen.getByText(PAUSED)).toBeTruthy();
    });
  });

  describe("when a run the frame dropped for a newer one answers late", () => {
    /** @scenario "A widget refused for memory three times in a row stops following auto-refresh" */
    it("stays paused", async () => {
      executorAnswers({ main: [refused, refused, refused, answered] });
      await refreshThrough({ ticks: 3 });

      await frameDropsRun();

      expect(screen.getByText(PAUSED)).toBeTruthy();
      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(3 * MINUTE);
    });
  });

  describe("when the member clicks Retry on the card", () => {
    /** @scenario "A paused widget runs again when the member asks" */
    it("runs over the current period and follows the refresh again", async () => {
      executorAnswers({ main: [refused, refused, refused] });
      const view = await refreshThrough({ ticks: 3 });
      view.rerender(boardAt({ tick: 4 }));

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(4 * MINUTE);
      expect(lastExecutorWindow()).toEqual({ start: 4 * MINUTE - DAY, end: 4 * MINUTE });
      expect(screen.queryByText(PAUSED)).toBeNull();
    });
  });

  describe("when the member clicks Refresh now", () => {
    /** @scenario "A paused widget runs again when the member asks" */
    it("runs over the current period and follows the refresh again", async () => {
      executorAnswers({ main: [refused, refused, refused] });
      const view = await refreshThrough({ ticks: 3 });

      // The clock lands first, then the click is counted (`useDashboardAutoRefresh`).
      view.rerender(boardAt({ tick: 4 }));
      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(3 * MINUTE);
      view.rerender(boardAt({ tick: 4, refreshNows: 1 }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(4 * MINUTE);
      expect(lastExecutorWindow()).toEqual({ start: 4 * MINUTE - DAY, end: 4 * MINUTE });
      view.rerender(boardAt({ tick: 5, refreshNows: 1 }));
      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(5 * MINUTE);
    });
  });

  describe("when the member picks another range or step", () => {
    /** @scenario "A paused widget runs again when the member asks" */
    it("runs over the new period", async () => {
      executorAnswers({ main: [refused, refused, refused] });
      const view = await refreshThrough({ ticks: 3 });

      view.rerender(boardAt({ tick: 4, periodKey: "7d:auto" }));

      expect(lastFrameProps().dashboardContext.refreshedAt).toBe(4 * MINUTE);
      expect(screen.queryByText(PAUSED)).toBeNull();
    });
  });
});
