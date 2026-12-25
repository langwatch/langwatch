// @vitest-environment jsdom
/**
 * What a board widget's frame tells the card around it: each value at mount and once per change,
 * whatever callbacks the card makes on a render, and that it left when it unmounts.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import { lwqlResult } from "../../../../../__tests__/lwql-fixtures.ts";
import { AnalyticsHostProvider } from "../../../../../model/analytics-host.ts";
import { StubAnalyticsHost } from "../../../../../testing.tsx";
import { DashboardWidgetFrameOverWindow } from "../dashboard-widget-frame.tsx";
import type { SandboxedChartFrameProps } from "../sandboxed-chart-frame.tsx";

const GRAPH = {
  version: 1,
  code: "export default function Widget() { return null; }",
  queries: [{ name: "main", sql: "SELECT 1" }],
};
const TIME_WINDOW = { start: 1_000, end: 2_000 };

/** A refusal as the tRPC client throws it: the handled error rides in `data`. */
const TIMED_OUT = {
  message: "query_timeout",
  data: {
    httpStatus: 504,
    error: { code: "query_timeout", httpStatus: 504, fault: "platform" },
  },
};

/** Each report a card heard, in order: which one, and its value. */
type Heard = [report: string, value: unknown][];

/** New callbacks on every call, as a card makes them on every render. */
const reportsInto = (heard: Heard) => ({
  onFaceChange: (face: unknown) => void heard.push(["face", face]),
  onLimitFailureChange: (limited: boolean) => void heard.push(["limit", limited]),
  onLimitsChange: (limits: string) => void heard.push(["limits line", limits]),
  onExportChange: (widgetExport: unknown) => void heard.push(["export", widgetExport]),
  onEmptyChange: (empty: boolean) => void heard.push(["empty", empty]),
});

/** The widget's frame, reporting into `heard`; without it, its card listens to nothing. */
const frame = ({ heard, periodKey = "24h:auto" }: { heard?: Heard; periodKey?: string }) => (
  <AnalyticsHostProvider value={new StubAnalyticsHost()}>
    <DesignSystemProvider forcedTheme="light">
      <DashboardWidgetFrameOverWindow
        id="graph_1"
        graph={GRAPH}
        projectId="project_1"
        projectSlug="project"
        maxHeight={300}
        timeWindow={TIME_WINDOW}
        periodKey={periodKey}
        {...(heard ? reportsInto(heard) : {})}
      />
    </DesignSystemProvider>
  </AnalyticsHostProvider>
);

const valuesOf = ({ heard, report }: { heard: Heard; report: string }) =>
  heard.filter(([name]) => name === report).map(([, value]) => value);

/** The frame runs its query once and the server answers. */
async function frameRuns() {
  const props = frameProps.mock.calls.at(-1)?.[0];
  if (!props) throw new Error("the frame never rendered");
  await act(async () => {
    await props
      .executeQuery({ queryName: "main", params: {}, signal: new AbortController().signal })
      .catch(() => undefined);
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("given a widget's frame that reports to its card", () => {
  describe("when the card renders again with new callbacks and the same data", () => {
    it("reports nothing again", async () => {
      lwqlQuery.mockResolvedValue(lwqlResult({ rows: [{ n: 1 }] }));
      const heard: Heard = [];
      const view = render(frame({ heard }));
      await frameRuns();
      const before = [...heard];
      expect(new Set(before.map(([report]) => report))).toEqual(
        new Set(["face", "limit", "limits line", "export", "empty"]),
      );

      view.rerender(frame({ heard }));
      view.rerender(frame({ heard }));

      expect(heard).toEqual(before);
    });
  });

  describe("when a value changes after the card made new callbacks", () => {
    it("tells the newest callback once, and the older one nothing", async () => {
      lwqlQuery.mockRejectedValue(TIMED_OUT);
      const older: Heard = [];
      const newest: Heard = [];
      const view = render(frame({ heard: older }));
      view.rerender(frame({ heard: newest }));
      expect(newest).toEqual([]);

      await frameRuns();
      view.rerender(frame({ heard: newest }));

      expect(valuesOf({ heard: older, report: "limit" })).toEqual([false]);
      expect(valuesOf({ heard: newest, report: "limit" })).toEqual([true]);
      expect(valuesOf({ heard: newest, report: "face" })).toEqual(["failed"]);
    });
  });

  describe("when it unmounts", () => {
    it("reports that it is neither on a limit nor empty", async () => {
      lwqlQuery.mockRejectedValue(TIMED_OUT);
      const heard: Heard = [];
      const view = render(frame({ heard }));
      await frameRuns();
      heard.length = 0;

      view.unmount();

      expect(heard).toEqual([
        ["limit", false],
        ["empty", false],
      ]);
    });
  });

  describe("when it starts over on another period", () => {
    it("reports its values from the start", async () => {
      lwqlQuery.mockRejectedValue(TIMED_OUT);
      const heard: Heard = [];
      const view = render(frame({ heard }));
      await frameRuns();
      heard.length = 0;

      view.rerender(frame({ heard, periodKey: "7d:auto" }));

      expect(valuesOf({ heard, report: "face" })).toEqual(["chart"]);
      expect(valuesOf({ heard, report: "limit" }).at(-1)).toBe(false);
    });
  });

  describe("when its card starts to listen after it mounted", () => {
    it("reports the values it holds by then", async () => {
      lwqlQuery.mockRejectedValue(TIMED_OUT);
      const heard: Heard = [];
      const view = render(frame({}));
      await frameRuns();

      view.rerender(frame({ heard }));

      expect(valuesOf({ heard, report: "limit" })).toEqual([true]);
      expect(valuesOf({ heard, report: "face" })).toEqual(["failed"]);
    });
  });
});
