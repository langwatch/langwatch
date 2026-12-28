/**
 * @vitest-environment jsdom
 * Each board's widget card tells the frame who reads it, and the curated board warns when
 * several widgets hit a limit. Only the sandboxed frame is stood in for; the failure travels the
 * real executor and frame.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */

import { UiProcedureRefusal, type UiProcedureAnswer } from "@langwatch/browser/testing-transport";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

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
import type { BoardPeriod } from "../model/board-period.ts";
import type { BoardWidget } from "../model/board-widgets.ts";
import { curatedBoardById } from "../model/curated-boards.ts";
import { BoardWidgetCard } from "../ui/sections/board-widget-card.tsx";
import CuratedBoardScreen from "../ui/sections/curated-board.screen.tsx";
import { CuratedWidgetCard } from "../ui/sections/curated-widget-card.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const PERIOD: BoardPeriod = { periodStart: 1_000, periodEnd: 2_000, granularitySeconds: 3600 };
const DEFINITION = {
  version: 1 as const,
  code: "export default function Widget() { return null; }",
  queries: [{ name: "main", sql: "SELECT count() AS n FROM analytics.traces" }],
};
const BUILT_IN_WORDS =
  "Nothing is broken. This widget needed more memory than LangWatch allows. A shorter time range may help.";

const overMemory: UiProcedureAnswer = (call) => {
  if (call.path === "analytics.lwql.query") {
    return Promise.reject(new UiProcedureRefusal("query_memory_exceeded", 422));
  }
  if (call.path === "boards.getAll" || call.path === "boards.listStarred") {
    return Promise.resolve([]);
  }
  return NO_PROCEDURES(call);
};

/** Refuses the widget's query as timed out, with what the server says of its reads. */
const overTime =
  (meta: Record<string, unknown>): UiProcedureAnswer =>
  (call) =>
    call.path === "analytics.lwql.query"
      ? Promise.reject(new UiProcedureRefusal("query_timeout", 504, meta))
      : overMemory(call);

/** Runs the first query of each frame on screen, in order, the way the widget's code would. */
async function framesRun({ queryNames }: { queryNames: readonly string[] }) {
  const found = await screen.findAllByTestId("sandboxed-frame");
  for (const [index, frame] of found.entries()) {
    const props = frames.get(frame);
    const queryName = queryNames[index];
    if (!props || !queryName) continue;
    await act(async () => {
      await props
        .executeQuery({ queryName, params: {}, signal: new AbortController().signal })
        .catch(() => undefined);
    });
  }
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** A From LangWatch widget's card, whose reader can never change the query. */
const builtInCard = () => (
  <CuratedWidgetCard
    widget={{
      key: "volume",
      name: "Volume",
      definition: DEFINITION,
      layout: { gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 4 },
    }}
    frameId="release-volume"
    templateId="release"
    boardName="Release check"
    projectId="proj-1"
    projectSlug="test-project"
    colSpan={4}
    rowSpan={4}
    timeWindow={{ start: 1_000, end: 2_000 }}
    granularitySeconds={3600}
    periodKey="30d:auto"
  />
);

describe("given a limit failure on a From LangWatch widget", () => {
  /** @scenario "A built-in widget that fails on a limit says nothing is broken" */
  it("says nothing is broken and offers Retry and no edit action", async () => {
    renderDashboards({
      element: builtInCard(),
      host: new StubAnalyticsHost({ permissions: [...ANALYTICS_MEMBER_PERMISSIONS] }),
      answer: overMemory,
    });
    await framesRun({ queryNames: ["main"] });

    expect(screen.getByText(BUILT_IN_WORDS)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit with Langy" })).toBeNull();
  });
});

describe("given a limit failure on a stored board's widget while the board is being written", () => {
  /** @scenario "Edit actions wait while the board is being written" */
  it("disables the edit actions but not Retry", async () => {
    const widget: BoardWidget = {
      id: "w-1",
      name: "Volume",
      definition: DEFINITION,
      placement: { graphId: "w-1", gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 4 },
    };
    renderDashboards({
      element: (
        <BoardWidgetCard
          widget={widget}
          projectId="proj-1"
          projectSlug="checkout"
          dashboardId="board-1"
          boardName="Weekly review"
          period={PERIOD}
          periodKey="30d:auto"
          isWriting
          langy={{
            ask: vi.fn(),
            setUp: vi.fn(),
            setUpMissing: vi.fn(),
            askAbout: vi.fn(),
            act: vi.fn(),
          }}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
        />
      ),
      host: new StubAnalyticsHost({
        permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
        project: { id: "proj-1", slug: "checkout", name: "Checkout Agent", hasFirstMessage: true },
      }),
      answer: overMemory,
    });
    await framesRun({ queryNames: ["main"] });

    expect(screen.getByRole("button", { name: "Edit code" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit with Langy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });
});

describe("given a query over both databases that runs out of time", () => {
  const OVER_TIME = "Nothing is broken. This widget took longer than LangWatch allows.";
  /** The reads the server lists for the shipped "changes" query (CHANGES_SQL). */
  const reads = [
    { view: "prompt_versions", timeColumn: "CreatedAt", window: "no-effect", wideColumns: [] },
    { view: "trace_metrics", timeColumn: "OccurredAt", window: "reaches-scan", wideColumns: [] },
  ];
  const STOPS = [
    ["PostgreSQL", { reads, ignoresTimeRange: true }, OVER_TIME],
    ["ClickHouse", { reads }, `${OVER_TIME} Pick a shorter time range.`],
  ] as const;

  /** @scenario "A card proposes no time range when the server says none helps" */
  it.each(STOPS)("fits a built-in card's step to a stop by %s", async (_by, meta, words) => {
    renderDashboards({
      element: builtInCard(),
      host: new StubAnalyticsHost({ permissions: [...ANALYTICS_MEMBER_PERMISSIONS] }),
      answer: overTime(meta),
    });
    await framesRun({ queryNames: ["main"] });

    expect(screen.getByText(words)).toBeInTheDocument();
  });

  /** @scenario "A card proposes no time range when the server says none helps" */
  it.each(STOPS)("fits a non-editor's step to a stop by %s", async (_by, meta, words) => {
    renderDashboards({
      element: (
        <BoardWidgetCard
          widget={{
            id: "w-1",
            name: "Volume",
            definition: DEFINITION,
            placement: { graphId: "w-1", gridColumn: 0, gridRow: 0, colSpan: 4, rowSpan: 4 },
          }}
          projectId="proj-1"
          projectSlug="checkout"
          dashboardId="board-1"
          boardName="Weekly review"
          period={PERIOD}
          periodKey="30d:auto"
          isWriting={false}
        />
      ),
      host: new StubAnalyticsHost({
        permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
        project: { id: "proj-1", slug: "checkout", name: "Checkout Agent", hasFirstMessage: true },
      }),
      answer: overTime(meta),
    });
    await framesRun({ queryNames: ["main"] });

    expect(screen.getByText(words)).toBeInTheDocument();
    expect(
      screen.getByText("Ask someone who can edit this dashboard to change the query."),
    ).toBeInTheDocument();
  });
});

describe("given several widgets of a From LangWatch board end on a limit failure", () => {
  /** @scenario "Two widgets that failed on a limit are told once above the board" */
  it("shows the limit warning above the board", async () => {
    const widgets = curatedBoardById("release")?.widgets ?? [];
    renderDashboards({
      element: <CuratedBoardScreen />,
      host: new StubAnalyticsHost({
        flags: { release_dashboards: true },
        permissions: [...ANALYTICS_MEMBER_PERMISSIONS],
        route: { params: { templateId: "release" }, query: {} },
      }),
      answer: overMemory,
    });
    await framesRun({
      queryNames: widgets.map(({ definition }) => definition.queries[0]?.name ?? ""),
    });

    expect(await screen.findByTestId("limit-failed-widgets-banner")).toBeInTheDocument();
  });
});
