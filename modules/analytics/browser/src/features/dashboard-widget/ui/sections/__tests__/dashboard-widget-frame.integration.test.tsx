// @vitest-environment jsdom
/**
 * A placed dashboard widget follows the period, hands refresh ticks to its frame, shows its
 * code's own errors, and draws what its queries' completeness reports say in place of the chart.
 * @see specs/analytics/custom-chart-playground-dashboard-placement.feature
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 * @see modules/analytics/specs/dashboard-widget-time-zone.feature
 */
import type { QueryCompleteness } from "@langwatch/analytics-contract";
import type { ChartQueryError } from "@langwatch/analytics-contract/chart-frame-protocol";
import type { UiAnalytics } from "@langwatch/browser-host/analytics";
import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import {
  createUiHostServicesFromHost,
  RecordingUiAnalytics,
} from "@langwatch/browser-host/testing";
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { periodMock, executorMock, frameProps } = vi.hoisted(() => ({
  periodMock: vi.fn(),
  executorMock: vi.fn(),
  frameProps: vi.fn<(props: SandboxedChartFrameProps) => void>(),
}));

vi.mock("../../../../../behavior/use-analytics-period.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnalyticsPeriod: () => periodMock(),
}));

vi.mock("../../../behavior/use-dashboard-widget-executor.ts", () => ({
  useDashboardWidgetExecutor: (...args: unknown[]) => executorMock(...args),
}));

vi.mock("../sandboxed-chart-frame.tsx", () => ({
  SandboxedChartFrame: (props: SandboxedChartFrameProps) => {
    frameProps(props);
    return <div data-testid="sandboxed-frame">{props.cover}</div>;
  },
}));

import { ChartGridStackedContext } from "../../../../../behavior/chart-grid-stacked.ts";
import type { AnalyticsHostProject } from "../../../../../model/analytics-host.ts";
import { AnalyticsHostProvider } from "../../../../../model/analytics-host.ts";
import type { WidgetLimitAudience } from "../../../../../model/dashboard-widget/widget-limit-failure.ts";
import { StubAnalyticsHost } from "../../../../../testing.tsx";
import { DashboardRefreshedAtContext } from "../../../../../ui/sections/use-dashboard-auto-refresh.ts";
import {
  DashboardWidgetFrame,
  DashboardWidgetFrameOverWindow,
} from "../dashboard-widget-frame.tsx";
import type { SandboxedChartFrameProps } from "../sandboxed-chart-frame.tsx";

function lastFrameProps(): SandboxedChartFrameProps {
  const props = frameProps.mock.calls.at(-1)?.[0];
  if (!props) throw new Error("the frame never rendered");
  return props;
}

const GRAPH = {
  version: 1,
  code: "export default function Widget() { return null; }",
  queries: [{ name: "main", sql: "SELECT 1" }],
};

const period = ({ startMs, endMs }: { startMs: number; endMs: number }) => ({
  period: {
    startDate: { epochMilliseconds: startMs },
    endDate: { epochMilliseconds: endMs },
  },
});

const widget = (refreshedAt?: number, graph = GRAPH) => (
  <AnalyticsHostProvider value={new StubAnalyticsHost()}>
    <DesignSystemProvider forcedTheme="light">
      <DashboardRefreshedAtContext.Provider value={refreshedAt}>
        <DashboardWidgetFrame
          id="graph_1"
          graph={graph}
          projectId="project_1"
          projectSlug="project"
          maxHeight={300}
        />
      </DashboardRefreshedAtContext.Provider>
    </DesignSystemProvider>
  </AnalyticsHostProvider>
);

/** The widget on board_1, under a host whose analytics records what it reports. */
const reportingWidget = (analytics: UiAnalytics) => (
  <UiHostServicesContextProvider
    value={{
      ...createUiHostServicesFromHost({
        route: () => ({ params: {}, query: {} }),
        navigate: () => void 0,
      }),
      analytics,
    }}
  >
    <AnalyticsHostProvider value={new StubAnalyticsHost()}>
      <DashboardWidgetFrame
        id="graph_1"
        graph={GRAPH}
        projectId="project_1"
        projectSlug="project"
        maxHeight={300}
        dashboardId="board_1"
      />
    </AnalyticsHostProvider>
  </UiHostServicesContextProvider>
);

beforeEach(() => {
  periodMock.mockReturnValue(period({ startMs: 1_000, endMs: 2_000 }));
  executorMock.mockReturnValue({
    executeQuery: vi.fn(),
    readEarlier: () => undefined,
    params: { timeWindow: { start: 1_000, end: 2_000 }, granularitySeconds: 3600 },
    limits: [],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("given a placed dashboard widget", () => {
  describe("when it mounts", () => {
    /** @scenario "A placed dashboard widget follows the dashboard's period control" */
    it("hands the executor the dashboard's own period as its time window", () => {
      render(widget());

      expect(executorMock).toHaveBeenCalledWith("project_1", GRAPH.queries, {
        timeWindow: { start: 1_000, end: 2_000 },
        keepFor: { readerId: "user-1", periodKey: "1000:2000" },
      });
    });
  });

  describe("when the dashboard's period changes", () => {
    /** @scenario "A placed dashboard widget follows the dashboard's period control" */
    it("re-derives the window from the new period", () => {
      const { rerender } = render(widget());

      periodMock.mockReturnValue(period({ startMs: 5_000, endMs: 9_000 }));
      rerender(widget());

      expect(executorMock).toHaveBeenLastCalledWith("project_1", GRAPH.queries, {
        timeWindow: { start: 5_000, end: 9_000 },
        keepFor: { readerId: "user-1", periodKey: "5000:9000" },
      });
    });
  });

  describe("when its queries do or do not declare the reader's zone", () => {
    /** @scenario "TZ16 A widget whose queries do not bind the time zone keeps UTC labels" */
    it.each([
      ["SELECT {dashboard_context_timezone:String} AS zone", true],
      ["SELECT toStartOfDay(OccurredAt) AS day FROM traces", false],
    ])("for %j tells the frame the zone is bound: %s", (sql, isTimezoneBound) => {
      render(widget(undefined, { ...GRAPH, queries: [{ name: "main", sql }] }));

      expect(lastFrameProps().dashboardContext).toMatchObject({ isTimezoneBound });
    });
  });

  describe("when the grid around it stacks or keeps its layout", () => {
    /** @scenario "The grid tells each card's frame whether it is stacked" */
    it.each([true, false])("tells the frame it is stacked: %s", (stacked) => {
      render(
        <ChartGridStackedContext.Provider value={stacked}>
          {widget()}
        </ChartGridStackedContext.Provider>,
      );

      expect(lastFrameProps().stacked ?? false).toBe(stacked);
      expect(lastFrameProps().dashboardContext).not.toHaveProperty("stacked");
    });
  });

  describe("when the dashboard refreshes on its schedule", () => {
    it("hands each refresh tick to the frame as a dashboard context change", () => {
      const { rerender } = render(widget(undefined));
      const before = lastFrameProps().dashboardContext;
      expect(before.refreshedAt).toBeUndefined();

      rerender(widget(123_456));
      const after = lastFrameProps().dashboardContext;
      expect(after.refreshedAt).toBe(123_456);
      expect(after).not.toBe(before);
    });
  });

  describe("when the widget's code reports an error", () => {
    /** @scenario "A widget's own error is shown, not dropped" */
    it("shows a warning on the card and leaves the frame mounted", () => {
      render(widget());
      expect(screen.queryByTestId("frame-diagnostic-badge")).toBeNull();

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: "Render error: cannot read x of undefined",
        });
      });

      expect(screen.getByTestId("frame-diagnostic-badge")).toBeTruthy();
      expect(screen.getByTestId("sandboxed-frame")).toBeTruthy();
    });
  });
});

describe("given a placed dashboard widget whose frame reports an error", () => {
  describe("when the widget crashes while drawing, and says so twice", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports one exception naming the frame, the board and the widget", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));
      const crash = {
        level: "error",
        source: "lw.error",
        text: "Render error: x is undefined",
      } as const;

      act(() => {
        lastFrameProps().onLog(crash);
        lastFrameProps().onLog(crash);
      });

      expect(analytics.exceptions).toHaveLength(1);
      // Text only: an Error built here would carry this host's stack, not the widget's.
      expect(analytics.exceptions[0]?.error).toBe("Render error: x is undefined");
      expect(analytics.exceptions[0]?.properties).toEqual({
        surface: "dashboard_widget_frame",
        widgetId: "graph_1",
        dashboardId: "board_1",
      });
    });
  });

  describe("when the crash text runs over several lines", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports only the first line", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: "Render error: x is undefined\n  at row value secret-ish",
        });
      });

      expect(analytics.exceptions[0]?.error).toBe("Render error: x is undefined");
    });
  });

  describe("when two crashes share a first line but differ on later lines", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports the crash once", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));
      const crashWith = (detail: string) =>
        ({
          level: "error",
          source: "lw.error",
          text: `Render error: x is undefined\n  at ${detail}`,
        }) as const;

      act(() => {
        lastFrameProps().onLog(crashWith("row one"));
        lastFrameProps().onLog(crashWith("row two"));
      });

      expect(analytics.exceptions).toHaveLength(1);
    });
  });

  describe("when the crash text is one very long line", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports at most 200 characters", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: `Render error: ${"x".repeat(500)}`,
        });
      });

      expect(String(analytics.exceptions[0]?.error).length).toBeLessThanOrEqual(200);
    });
  });

  describe("when a crash's first line runs past 200 characters with a key across the cut", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("drops the partial word, so no start of the key is sent", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));
      const prefix = `Widget crashed while rendering: ${"x ".repeat(79)}`;
      const key = `sk-${"A1b2C3d4E5".repeat(3)}`;

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: `${prefix}${key} and then more text`,
        });
      });

      const reported = String(analytics.exceptions[0]?.error);
      expect(prefix).toHaveLength(190);
      expect(reported).not.toContain("sk-");
      expect(reported).not.toContain("A1b2C3d4E5");
    });
  });

  describe("when the widget keeps crashing with new first lines", () => {
    /** @scenario "Telemetry: a widget that keeps crashing with new messages stops reporting after five" */
    it("reports the first five distinct crashes and no more", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));
      const crashWith = (text: string) => ({ level: "error", source: "lw.error", text }) as const;

      act(() => {
        for (let n = 1; n <= 7; n++) lastFrameProps().onLog(crashWith(`Render error: row ${n}`));
        lastFrameProps().onLog(crashWith("Render error: row 1"));
      });

      expect(analytics.exceptions.map(({ error }) => error)).toEqual([
        "Render error: row 1",
        "Render error: row 2",
        "Render error: row 3",
        "Render error: row 4",
        "Render error: row 5",
      ]);
    });
  });

  describe("when the frame's own libraries do not load", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports it under the frame's load surface", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: "Compiler failed to load: Babel did not load from the CDN.",
        });
      });

      expect(analytics.exceptions.map(({ properties }) => properties)).toEqual([
        { surface: "dashboard_widget_frame_load", widgetId: "graph_1", dashboardId: "board_1" },
      ]);
    });
  });

  describe("when the frame refuses the widget's own source, or the code logs an error", () => {
    /** @scenario "Telemetry: a chart or a board header action that crashes while drawing is reported as an exception" */
    it("reports nothing", () => {
      const analytics = new RecordingUiAnalytics();
      renderWithDesignSystem(reportingWidget(analytics));

      act(() => {
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: "Compile error: Unexpected token (1:7)",
        });
        lastFrameProps().onLog({
          level: "error",
          source: "lw.error",
          text: "No default export: The widget file must export default a React component.",
        });
        lastFrameProps().onLog({ level: "error", source: "console", text: "Render error" });
      });

      expect(screen.getByTestId("frame-diagnostic-badge")).toBeTruthy();
      expect(analytics.exceptions).toEqual([]);
    });
  });
});

const report = (overrides: Partial<QueryCompleteness>): QueryCompleteness => ({
  state: "complete",
  unit: "traces",
  total: 10,
  fields: [],
  ...overrides,
});
const MISSING_COST = report({
  state: "missing",
  fields: [{ field: "TotalCost", label: "total cost", present: 0 }],
});
const BROKEN: ChartQueryError = {
  code: "lwql_unknown_identifier",
  title: "Unknown column",
  message: "The query reads a column that does not exist.",
};
const OUT_OF_MEMORY: ChartQueryError = {
  ...BROKEN,
  code: "query_memory_exceeded",
  message: "Narrow the search so it reads less, then try again.",
};
const TIMED_OUT: ChartQueryError = { ...OUT_OF_MEMORY, code: "query_timeout" };
const READ_TOO_MUCH: ChartQueryError = { ...OUT_OF_MEMORY, code: "query_scan_limit_exceeded" };
const BUSY: ChartQueryError = { ...BROKEN, code: "lwql_busy", retryable: true };

const resultWith = (completeness?: QueryCompleteness) => ({
  columns: [],
  rows: [],
  statistics: {},
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: false,
  ...(completeness ? { completeness } : {}),
});

const PROJECT: AnalyticsHostProject = {
  id: "project_1",
  slug: "project",
  name: "Checkout Agent",
  hasFirstMessage: true,
};

/** The board's widget, over a window, as a board card draws it. */
const boardWidget = ({
  project = PROJECT,
  graph = GRAPH,
  host = new StubAnalyticsHost({ project }),
  ...props
}: {
  project?: AnalyticsHostProject;
  host?: StubAnalyticsHost;
  graph?: unknown;
  timeWindow?: { start: number; end: number };
  periodKey?: string;
  onAskLangyToSetUp?: (missing: { field: string; label: string }) => void;
  onEmptyChange?: (empty: boolean) => void;
  onLimitFailureChange?: (limited: boolean) => void;
  limitAudience?: WidgetLimitAudience;
}) => (
  <AnalyticsHostProvider value={host}>
    <DesignSystemProvider forcedTheme="light">
      <DashboardWidgetFrameOverWindow
        id="graph_1"
        graph={graph}
        projectId="project_1"
        projectSlug="project"
        maxHeight={300}
        widgetName="Cost per trace"
        timeWindow={{ start: 1_000, end: 2_000 }}
        periodKey="7d:auto"
        {...props}
      />
    </DesignSystemProvider>
  </AnalyticsHostProvider>
);

/** The frame runs its query once; the executor answers with `answer`. */
function frameRuns(answer: () => Promise<unknown>) {
  const executeQuery = vi.fn(answer);
  executorMock.mockReturnValue({
    executeQuery,
    readEarlier: () => undefined,
    params: { timeWindow: { start: 1_000, end: 2_000 }, granularitySeconds: 3600 },
    limits: [],
  });
  return async () => {
    await act(async () => {
      await lastFrameProps()
        .executeQuery({ queryName: "main", params: {}, signal: new AbortController().signal })
        .catch(() => undefined);
    });
  };
}

describe("given a widget on a board", () => {
  describe("when its query found no traffic", () => {
    /** @scenario "A widget whose query found no traffic says so" */
    it("says so in place of the chart", async () => {
      const run = frameRuns(() =>
        Promise.resolve(resultWith(report({ state: "no_traffic", total: 0 }))),
      );
      render(boardWidget({}));
      await run();

      expect(screen.getByText("No traces in this period")).toBeTruthy();
    });
  });

  describe("when its query needs a field no trace carries", () => {
    /** @scenario "A widget whose query needs a field no trace carries shows the setup view" */
    it("names the field and hands it to Langy", async () => {
      const onAskLangyToSetUp = vi.fn();
      const run = frameRuns(() => Promise.resolve(resultWith(MISSING_COST)));
      render(boardWidget({ onAskLangyToSetUp }));
      await run();

      expect(screen.getByText("Needs total cost")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Ask Langy to help" }));
      expect(onAskLangyToSetUp).toHaveBeenCalledWith({ field: "TotalCost", label: "total cost" });
    });

    /** @scenario "The setup view has no Langy button where the board offers no Langy" */
    it("offers no Langy button when the board has no hand-off", async () => {
      const run = frameRuns(() => Promise.resolve(resultWith(MISSING_COST)));
      render(boardWidget({}));
      await run();

      expect(screen.getByText("Needs total cost")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Ask Langy to help" })).toBeNull();
    });
  });

  describe("when its query fails for good before it ever answered", () => {
    /** @scenario "A widget whose query fails says so and offers Retry" */
    it("says it couldn't load, gives the reason, and Retry starts it over", async () => {
      const run = frameRuns(() => Promise.reject(BROKEN));
      render(boardWidget({}));
      await run();

      expect(screen.getByText("Couldn't load")).toBeTruthy();
      expect(screen.getByText(BROKEN.message)).toBeTruthy();
      const rendersBefore = frameProps.mock.calls.length;

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
      expect(frameProps.mock.calls.length).toBeGreaterThan(rendersBefore);
    });
  });

  describe("when its query is refused for reading a view with no time window", () => {
    const REWRITE_HINT =
      "Add a lower bound on traces.OccurredAt: WHERE OccurredAt >= {dashboard_context_period_start:DateTime} " +
      "for a widget that follows the dashboard's period, or WHERE OccurredAt >= now() - INTERVAL 7 DAY.";
    const REFUSED: ChartQueryError = {
      code: "lwql_not_permitted",
      title: "This query isn't allowed here",
      message:
        "This endpoint runs one read-only SELECT over the analytics datasets. Remove anything else and try again.",
      hint: REWRITE_HINT,
    };

    /** @scenario "A saved widget with no time window shows its editor the view and the rewrite" */
    it("shows an editor the view and the rewrite", async () => {
      const run = frameRuns(() => Promise.reject(REFUSED));
      render(boardWidget({ limitAudience: { kind: "editable", onEditCode: vi.fn() } }));
      await run();

      expect(screen.getByText("Couldn't load")).toBeTruthy();
      expect(screen.getByText(REWRITE_HINT)).toBeTruthy();
    });

    /** @scenario "A saved widget with no time window shows its editor the view and the rewrite" */
    it("shows a reader who cannot edit the registry's words, not the rewrite", async () => {
      const run = frameRuns(() => Promise.reject(REFUSED));
      render(boardWidget({ limitAudience: { kind: "editable" } }));
      await run();

      expect(screen.getByText(REFUSED.message)).toBeTruthy();
      expect(screen.queryByText(REWRITE_HINT)).toBeNull();
    });
  });

  describe("when its query fails on a limit", () => {
    const READER_STEP = "Pick a shorter time range.";
    const MEMORY_READER_STEP = "A shorter time range may help.";
    const OVER_MEMORY = "Nothing is broken. This widget needed more memory than LangWatch allows.";
    const OVER_TIME = "Nothing is broken. This widget took longer than the 60 s LangWatch allows.";
    const OVER_DATA = "Nothing is broken. This widget had to read more data than LangWatch allows.";

    /** @scenario "A built-in widget that fails on a limit says nothing is broken" */
    it.each([
      [OUT_OF_MEMORY, `${OVER_MEMORY} ${MEMORY_READER_STEP}`],
      [TIMED_OUT, `${OVER_TIME} ${READER_STEP}`],
      [READ_TOO_MUCH, `${OVER_DATA} ${READER_STEP}`],
    ])("tells a built-in card nothing is broken, for %#", async (error, words) => {
      const run = frameRuns(() => Promise.reject(error));
      render(boardWidget({ limitAudience: { kind: "built_in" } }));
      await run();

      expect(screen.getByText("Couldn't load")).toBeTruthy();
      expect(screen.getByText(words)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit code" })).toBeNull();
    });

    /** @scenario "An editable widget that fails on memory says its query used too much" */
    it("tells an editable card its query used too much memory and offers the edits", async () => {
      const onEditWithLangy = vi.fn();
      const onEditCode = vi.fn();
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      render(boardWidget({ limitAudience: { kind: "editable", onEditWithLangy, onEditCode } }));
      await run();

      expect(
        screen.getByText(
          `${OVER_MEMORY} Pick a shorter time range, add a filter, or read fewer columns.`,
        ),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Edit with Langy" }));
      fireEvent.click(screen.getByRole("button", { name: "Edit code" }));
      expect(onEditWithLangy).toHaveBeenCalledOnce();
      expect(onEditCode).toHaveBeenCalledOnce();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    });

    /** @scenario "An editable widget that fails on time says its query ran too long" */
    it("tells an editable card its query took longer than the 60 s a widget may take", async () => {
      const run = frameRuns(() => Promise.reject(TIMED_OUT));
      render(boardWidget({ limitAudience: { kind: "editable", onEditCode: vi.fn() } }));
      await run();

      expect(
        screen.getByText(`${OVER_TIME} Pick a shorter time range or add a filter.`),
      ).toBeTruthy();
    });

    /** @scenario "An editable widget that reads too much data says so" */
    it("tells an editable card its query read more data than a widget may read", async () => {
      const run = frameRuns(() => Promise.reject(READ_TOO_MUCH));
      render(boardWidget({ limitAudience: { kind: "editable", onEditCode: vi.fn() } }));
      await run();

      expect(
        screen.getByText(`${OVER_DATA} Pick a shorter time range or add a filter.`),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Edit code" })).toBeTruthy();
    });

    /** @scenario "A widget with no audience gets the built-in limit words" */
    it("tells a card with no audience nothing is broken, with no edit action", async () => {
      const run = frameRuns(() => Promise.reject(TIMED_OUT));
      render(boardWidget({}));
      await run();

      expect(screen.getByText(`${OVER_TIME} ${READER_STEP}`)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit code" })).toBeNull();
    });

    /** @scenario "A reader who cannot edit is told to ask someone who can" */
    it("tells a reader who cannot edit to ask someone who can", async () => {
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      render(boardWidget({ limitAudience: { kind: "editable" } }));
      await run();

      expect(screen.getByText(`${OVER_MEMORY} ${MEMORY_READER_STEP}`)).toBeTruthy();
      expect(
        screen.getByText("Ask someone who can edit this dashboard to change the query."),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit code" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Edit with Langy" })).toBeNull();
    });

    const SERVER_HINT =
      "Reading Attributes of traces is what needed the memory: read fewer of them, or a shorter period.";

    /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
    it("shows an editor the server's hint for its memory refusal in place of the generic step", async () => {
      const run = frameRuns(() => Promise.reject({ ...OUT_OF_MEMORY, hint: SERVER_HINT }));
      render(boardWidget({ limitAudience: { kind: "editable", onEditCode: vi.fn() } }));
      await run();

      expect(screen.getByText(`${OVER_MEMORY} ${SERVER_HINT}`)).toBeTruthy();
    });

    /** @scenario "The widget editor sees the server's hint; a reader keeps the reader text" */
    it("keeps the reader text for a reader who cannot edit, whatever the server hints", async () => {
      const run = frameRuns(() => Promise.reject({ ...OUT_OF_MEMORY, hint: SERVER_HINT }));
      render(boardWidget({ limitAudience: { kind: "editable" } }));
      await run();

      expect(screen.getByText(`${OVER_MEMORY} ${MEMORY_READER_STEP}`)).toBeTruthy();
      expect(screen.queryByText(SERVER_HINT, { exact: false })).toBeNull();
    });

    /** @scenario "A failed limit card carries short words beside the full words" */
    it.each([
      [OUT_OF_MEMORY, `${OVER_MEMORY} ${MEMORY_READER_STEP}`, "Hit the memory limit."],
      [TIMED_OUT, `${OVER_TIME} ${READER_STEP}`, "Took longer than 60 s."],
      [READ_TOO_MUCH, `${OVER_DATA} ${READER_STEP}`, "Read too much data."],
    ])("holds hidden short words beside the full ones for %#", async (error, full, short) => {
      const run = frameRuns(() => Promise.reject(error));
      render(boardWidget({ limitAudience: { kind: "editable" } }));
      await run();

      const message = screen.getByText(short).closest("[title]") as HTMLElement;
      expect(message.getAttribute("title")).toBe(full);
      expect(screen.getByText(short).getAttribute("aria-hidden")).toBe("true");
      expect(message.textContent).toContain(full);
      expect(screen.getByText(full).getAttribute("aria-hidden")).toBeNull();
      const note = screen.getByText("Ask someone to edit it.").closest("[title]") as HTMLElement;
      expect(note.getAttribute("title")).toBe(
        "Ask someone who can edit this dashboard to change the query.",
      );
    });

    /** @scenario "A failed limit card carries short words beside the full words" */
    it("gives a built-in card no short words", async () => {
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      render(boardWidget({ limitAudience: { kind: "built_in" } }));
      await run();

      expect(screen.queryByText("Hit the memory limit.")).toBeNull();
    });

    /** @scenario "Edit actions wait while the board is being written" */
    it("disables the edit actions but not Retry while the board is being written", async () => {
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      render(
        boardWidget({
          limitAudience: {
            kind: "editable",
            editsDisabled: true,
            onEditWithLangy: vi.fn(),
            onEditCode: vi.fn(),
          },
        }),
      );
      await run();

      expect(screen.getByRole("button", { name: "Edit with Langy" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(screen.getByRole("button", { name: "Edit code" })).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Retry" })).toHaveProperty("disabled", false);
    });

    /** @scenario "A failure that is not a limit keeps its existing message" */
    it.each<WidgetLimitAudience>([{ kind: "built_in" }, { kind: "editable", onEditCode: vi.fn() }])(
      "keeps another error's own message for a $kind card",
      async (limitAudience) => {
        const run = frameRuns(() => Promise.reject(BROKEN));
        render(boardWidget({ limitAudience }));
        await run();

        expect(screen.getByText(BROKEN.message)).toBeTruthy();
        expect(screen.queryByText(/Nothing is broken/)).toBeNull();
        expect(screen.queryByRole("button", { name: "Edit code" })).toBeNull();
      },
    );
  });

  describe("when its query is refused as busy", () => {
    /** @scenario "A failure the frame will retry does not fail the card yet" */
    it("keeps the widget's own face while the frame retries", async () => {
      const run = frameRuns(() => Promise.reject(BUSY));
      render(boardWidget({}));
      await run();

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });

  describe("when a later run of a query that answered fails", () => {
    /** @scenario "A failed refresh keeps the chart on the card" */
    it("keeps the widget's own face", async () => {
      const answers = [Promise.resolve(resultWith(report({}))), Promise.reject(BROKEN)];
      answers[1]?.catch(() => undefined);
      const run = frameRuns(() => answers.shift() ?? Promise.reject(BROKEN));
      render(boardWidget({}));
      await run();
      await run();

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });

  describe("when the period changes and the query then fails", () => {
    const LAST_7_DAYS = { start: 1_000, end: 2_000 };
    const LAST_30_DAYS = { start: 1_000, end: 4_000 };

    /** @scenario "A query that fails after the period changes shows the failed state" */
    it("shows the failed state, never the earlier period's rows", async () => {
      const answers = [Promise.resolve(resultWith(report({}))), Promise.reject(BROKEN)];
      answers[1]?.catch(() => undefined);
      const run = frameRuns(() => answers.shift() ?? Promise.reject(BROKEN));
      const { rerender } = render(boardWidget({ timeWindow: LAST_7_DAYS, periodKey: "7d:auto" }));
      await run();

      rerender(boardWidget({ timeWindow: LAST_30_DAYS, periodKey: "30d:auto" }));
      await run();

      expect(screen.getByText("Couldn't load")).toBeTruthy();
    });

    /** @scenario "Changing to another period of the same length starts the widget over" */
    it("starts over when another period has the same span", async () => {
      const answers = [Promise.resolve(resultWith(report({}))), Promise.reject(BROKEN)];
      answers[1]?.catch(() => undefined);
      const run = frameRuns(() => answers.shift() ?? Promise.reject(BROKEN));
      const { rerender } = render(boardWidget({ timeWindow: LAST_7_DAYS, periodKey: "1h:auto" }));
      await run();

      rerender(boardWidget({ timeWindow: LAST_7_DAYS, periodKey: "live:auto" }));
      await run();

      expect(screen.getByText("Couldn't load")).toBeTruthy();
    });

    /** @scenario "A failed card goes back to loading while a new period runs" */
    it("takes a failed card back to loading while the new period runs", async () => {
      const run = frameRuns(() => Promise.reject(BROKEN));
      const { rerender } = render(boardWidget({ timeWindow: LAST_7_DAYS, periodKey: "7d:auto" }));
      await run();
      expect(screen.getByText("Couldn't load")).toBeTruthy();

      rerender(boardWidget({ timeWindow: LAST_30_DAYS, periodKey: "30d:auto" }));

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
      expect(loadingFace()).not.toBeNull();
    });

    /** @scenario "A failed refresh of the same period keeps the chart on the card" */
    it("keeps the chart when a scheduled refresh of the same period fails", async () => {
      const answers = [Promise.resolve(resultWith(report({}))), Promise.reject(BROKEN)];
      answers[1]?.catch(() => undefined);
      const run = frameRuns(() => answers.shift() ?? Promise.reject(BROKEN));
      const { rerender } = render(boardWidget({ timeWindow: LAST_7_DAYS, periodKey: "7d:auto" }));
      await run();

      rerender(boardWidget({ timeWindow: { start: 61_000, end: 62_000 }, periodKey: "7d:auto" }));
      await run();

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });

  describe("when a failed widget's code is saved with the same queries", () => {
    /** @scenario "Saving new code with the same queries starts the widget over" */
    it("starts over and drops the failure", async () => {
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      const { rerender } = render(boardWidget({ limitAudience: { kind: "built_in" } }));
      await run();
      expect(screen.getByText("Couldn't load")).toBeTruthy();

      rerender(
        boardWidget({
          graph: { ...GRAPH, code: "export default function Widget() { return 1; }" },
          limitAudience: { kind: "built_in" },
        }),
      );

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });

  describe("when the frame drops a query it no longer needs", () => {
    it("does not count the aborted run as a failure", async () => {
      executorMock.mockReturnValue({
        executeQuery: vi.fn(() => Promise.reject(BROKEN)),
        readEarlier: () => undefined,
        params: { timeWindow: { start: 1_000, end: 2_000 }, granularitySeconds: 3600 },
        limits: [],
      });
      render(boardWidget({}));
      const aborted = new AbortController();
      aborted.abort();

      await act(async () => {
        await lastFrameProps()
          .executeQuery({ queryName: "main", params: {}, signal: aborted.signal })
          .catch(() => undefined);
      });

      expect(screen.queryByTestId("widget-state-face")).toBeNull();
    });
  });
  describe("when a frame that ended on a limit leaves the board", () => {
    /** @scenario "A widget that ended on a limit stops counting when its card leaves" */
    it("reports that it no longer failed on a limit", async () => {
      const onLimitFailureChange = vi.fn();
      const run = frameRuns(() => Promise.reject(OUT_OF_MEMORY));
      const { unmount } = render(boardWidget({ onLimitFailureChange }));
      await run();
      expect(onLimitFailureChange).toHaveBeenLastCalledWith(true);

      unmount();

      expect(onLimitFailureChange).toHaveBeenLastCalledWith(false);
    });
  });
});

/** A query the test answers when it says so. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const loadingFace = () => document.querySelector('[data-widget-state="loading"]');

describe("given a widget on a board whose queries are running", () => {
  describe("when none of its queries has answered yet", () => {
    /** @scenario "A widget shows a loading skeleton while its first query runs" */
    it("shows a skeleton until a query answers", async () => {
      const answer = deferred<unknown>();
      const run = frameRuns(() => answer.promise);
      render(boardWidget({}));
      expect(loadingFace()).not.toBeNull();
      expect(screen.getByText("Loading")).toBeTruthy();

      const running = run();
      answer.resolve(resultWith(report({})));
      await running;

      expect(loadingFace()).toBeNull();
    });
  });

  describe("when none has answered after 5 seconds", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A widget that loads for long says it is still loading" */
    it("says it is a slow query, still running", () => {
      vi.useFakeTimers();
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));
      expect(screen.queryByText("Slow query, still running…")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(4_999);
      });
      expect(screen.queryByText("Slow query, still running…")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });

      expect(screen.getByText("Slow query, still running…")).toBeTruthy();
    });
  });

  describe("when a query that answered runs again", () => {
    /** @scenario "A refresh keeps the chart, with no skeleton" */
    it("shows no skeleton", async () => {
      const answers: Promise<unknown>[] = [
        Promise.resolve(resultWith(report({}))),
        new Promise(() => undefined),
      ];
      const run = frameRuns(() => answers.shift() ?? new Promise(() => undefined));
      render(boardWidget({}));
      await run();
      void lastFrameProps().executeQuery({
        queryName: "main",
        params: {},
        signal: new AbortController().signal,
      });

      expect(loadingFace()).toBeNull();
    });
  });

  describe("when the frame waits to retry a busy query", () => {
    /** @scenario "A widget waiting to retry a busy query keeps its skeleton" */
    it("keeps the skeleton while no query is open", async () => {
      const run = frameRuns(() => Promise.reject(BUSY));
      render(boardWidget({}));
      await run();

      expect(loadingFace()).not.toBeNull();
    });
  });

  describe("when it has nothing to wait for", () => {
    /** @scenario "A widget with nothing to wait for shows no skeleton" */
    it("shows no skeleton for a widget with no queries", () => {
      render(boardWidget({ graph: { ...GRAPH, queries: [] } }));

      expect(loadingFace()).toBeNull();
    });

    /** @scenario "A widget with nothing to wait for shows no skeleton" */
    it("drops the skeleton once the widget's code reports an error", () => {
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));
      expect(loadingFace()).not.toBeNull();

      act(() => {
        lastFrameProps().onLog({ level: "error", source: "lw.error", text: "Render error" });
      });

      expect(loadingFace()).toBeNull();
    });

    /** @scenario "A widget with nothing to wait for shows no skeleton" */
    it("keeps no skeleton when a console error follows the code's own error", () => {
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));

      act(() => {
        lastFrameProps().onLog({ level: "error", source: "lw.error", text: "Render error" });
      });
      act(() => {
        lastFrameProps().onLog({ level: "error", source: "console", text: "noisy" });
      });

      expect(loadingFace()).toBeNull();
    });

    /** @scenario "A widget with nothing to wait for shows no skeleton" */
    it("keeps the skeleton when the widget only logs a console error while loading", () => {
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));

      act(() => {
        lastFrameProps().onLog({ level: "error", source: "console", text: "noisy but alive" });
      });

      expect(loadingFace()).not.toBeNull();
    });

    /** @scenario "A widget with nothing to wait for shows no skeleton" */
    it("drops the skeleton once the frame is up with no query open", () => {
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));
      expect(loadingFace()).not.toBeNull();

      act(() => {
        lastFrameProps().onIdleChange?.(true);
      });

      expect(loadingFace()).toBeNull();
    });
  });

  describe("when the widget's code crashed and the member retries", () => {
    /** @scenario "A member's Retry after a code error brings the skeleton back" */
    it("shows the skeleton again while the next load is pending", async () => {
      const run = frameRuns(() => Promise.reject(BROKEN));
      render(boardWidget({}));
      await run();
      act(() => {
        lastFrameProps().onLog({ level: "error", source: "lw.error", text: "Render error" });
      });

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(loadingFace()).not.toBeNull();
    });
  });

  describe("when a query starts after the frame had nothing to wait for", () => {
    /** @scenario "A query that starts after the frame was idle brings the skeleton back" */
    it("shows the skeleton again", () => {
      frameRuns(() => new Promise(() => undefined));
      render(boardWidget({}));
      act(() => {
        lastFrameProps().onIdleChange?.(true);
      });
      expect(loadingFace()).toBeNull();

      act(() => {
        lastFrameProps().onIdleChange?.(false);
      });

      expect(loadingFace()).not.toBeNull();
    });
  });
});

describe("given an empty widget on a board", () => {
  describe("when its project never received a trace and its query found no traffic", () => {
    /** @scenario "A widget in a project that never sent a trace says how to send one" */
    it("says how to send traces, and Set up tracing opens the traces page", async () => {
      const run = frameRuns(() =>
        Promise.resolve(resultWith(report({ state: "no_traffic", total: 0 }))),
      );
      const host = new StubAnalyticsHost({ project: { ...PROJECT, hasFirstMessage: false } });
      render(boardWidget({ host }));
      await run();

      expect(screen.getByText("No traces in this period")).toBeTruthy();
      expect(
        screen.getByText("Send traces with the LangWatch SDK to fill this widget."),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Set up tracing" }));
      expect(host.navigations[0]).toMatch(/^\/project\/traces(#|$)/);
    });
  });

  describe("when its project has received traces and its query found no traffic", () => {
    /** @scenario "A quiet period offers no setup" */
    it("says the period is empty and offers no setup", async () => {
      const run = frameRuns(() =>
        Promise.resolve(resultWith(report({ state: "no_traffic", total: 0 }))),
      );
      render(boardWidget({}));
      await run();

      expect(screen.getByText("No traces in this period")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Set up tracing" })).toBeNull();
    });
  });

  describe("when its query needs the user id no trace carries", () => {
    /** @scenario "The setup view says how to send the field it needs" */
    it("names the field and the metadata key that sends it", async () => {
      const run = frameRuns(() =>
        Promise.resolve(
          resultWith(
            report({
              state: "missing",
              fields: [{ field: "UserId", label: "user", present: 0 }],
            }),
          ),
        ),
      );
      render(boardWidget({}));
      await run();

      expect(screen.getByText("Needs user")).toBeTruthy();
      expect(
        screen.getByText("Send user_id in the trace metadata with the LangWatch SDK."),
      ).toBeTruthy();
    });
  });

  describe("when its evaluations query needs the model no evaluation carries", () => {
    /** @scenario "AC217 Needs model" */
    it("names the model and says to choose one in the evaluator's settings", async () => {
      const run = frameRuns(() =>
        Promise.resolve(
          resultWith(
            report({
              state: "missing",
              unit: "evaluations",
              fields: [{ field: "Model", label: "model", present: 0 }],
            }),
          ),
        ),
      );
      render(boardWidget({}));
      await run();

      expect(screen.getByText("Needs model")).toBeTruthy();
      expect(screen.getByText("Choose a model in the evaluator's settings.")).toBeTruthy();
    });
  });
});

describe("given a widget whose card wants to know when it is empty", () => {
  const emptyAfter = async (answer: () => Promise<unknown>) => {
    const onEmptyChange = vi.fn();
    const run = frameRuns(answer);
    render(boardWidget({ onEmptyChange }));
    await run();
    return onEmptyChange.mock.calls.at(-1)?.[0];
  };

  /** @scenario "The frame tells its card when the widget shows no data" */
  it("says empty for no traffic, the setup view, or a query with no rows", async () => {
    expect(
      await emptyAfter(() => Promise.resolve(resultWith(report({ state: "no_traffic" })))),
    ).toBe(true);
    cleanup();
    expect(await emptyAfter(() => Promise.resolve(resultWith(MISSING_COST)))).toBe(true);
    cleanup();
    expect(await emptyAfter(() => Promise.resolve(resultWith(report({}))))).toBe(true);
  });

  /** @scenario "The frame tells its card when the widget shows no data" */
  it("says not empty for a widget with rows, or still loading", async () => {
    const withRows = { ...resultWith(report({})), rows: [{ n: 1 }] };
    expect(await emptyAfter(() => Promise.resolve(withRows))).toBe(false);
    cleanup();

    const onEmptyChange = vi.fn();
    frameRuns(() => new Promise(() => undefined));
    render(boardWidget({ onEmptyChange }));
    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
  });

  /** @scenario "The frame tells its card when the widget shows no data" */
  it("says not empty once an empty widget's frame leaves its card", async () => {
    const onEmptyChange = vi.fn();
    const run = frameRuns(() => Promise.resolve(resultWith(report({}))));
    const { unmount } = render(boardWidget({ onEmptyChange }));
    await run();
    expect(onEmptyChange).toHaveBeenLastCalledWith(true);

    unmount();

    expect(onEmptyChange).toHaveBeenLastCalledWith(false);
  });
});
