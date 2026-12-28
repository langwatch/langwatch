/**
 * A builder graph paused after memory refusals, in a Reports card whose height is the chart's:
 * the paused notice and the card's Retry stay inside the card. jsdom has no layout.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { timeseriesState } = vi.hoisted(() => ({ timeseriesState: { current: {} as unknown } }));

vi.mock("../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    analytics: {
      getTimeseries: { useQuery: () => timeseriesState.current },
    },
    topics: { getTopicCounts: { useQuery: () => ({ data: undefined }) } },
    useUtils: () => ({
      analytics: {
        getTimeseries: { refetch: () => undefined },
        topUsedDocuments: { refetch: () => undefined },
        feedbacks: { refetch: () => undefined },
      },
    }),
  },
}));

import { DashboardRefetchIntervalContext } from "../../../behavior/use-dashboard-auto-refresh.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../testing.tsx";
import { CustomGraph, type CustomGraphInput } from "../custom-graph.tsx";

afterEach(cleanup);

const MINUTE = 60_000;
const CHART_HEIGHT = 240;

const MEMORY = {
  message: "query_memory_exceeded",
  data: {
    httpStatus: 422,
    error: { code: "query_memory_exceeded", httpStatus: 422, fault: "customer" },
  },
};

const lineGraph: CustomGraphInput = {
  graphId: "llmCallsGraph",
  graphType: "line",
  series: [
    {
      name: "LLM Calls",
      metric: "metadata.trace_id",
      aggregation: "cardinality",
      colorSet: "colors",
    },
  ],
  includePrevious: false,
  timeScale: 1,
  height: CHART_HEIGHT,
};

/** Reports over a fixed period; a new host per render re-renders the graph, as an answer does. */
const reports = () =>
  new StubAnalyticsHost({
    route: {
      params: {},
      query: { startDate: "2026-01-01T00:00:00.000Z", endDate: "2026-01-02T00:00:00.000Z" },
    },
  });

/** A Reports card: its height is the chart's, and it clips what spills out. */
const card = () => (
  <AnalyticsTestHarness host={reports()}>
    <DashboardRefetchIntervalContext.Provider value={MINUTE}>
      <div
        data-testid="card"
        style={{ width: "360px", height: `${CHART_HEIGHT}px`, overflow: "hidden" }}
      >
        <CustomGraph input={lineGraph} />
      </div>
    </DashboardRefetchIntervalContext.Provider>
  </AnalyticsTestHarness>
);

/** Renders the card through three refreshes, each refused for memory. */
function pausedCard() {
  const refusedAt = (count: number) => ({
    data: undefined,
    error: MEMORY,
    errorUpdatedAt: count * MINUTE,
    dataUpdatedAt: 0,
    isLoading: false,
    isFetching: false,
    refetch: () => undefined,
  });
  timeseriesState.current = refusedAt(0);
  const view = render(card());
  for (let count = 1; count <= 3; count++) {
    timeseriesState.current = refusedAt(count);
    view.rerender(card());
  }
}

function expectInsideCard(element: HTMLElement) {
  const bounds = screen.getByTestId("card").getBoundingClientRect();
  const box = element.getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(bounds.top - 1);
  expect(box.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
}

describe("given a builder graph in a Reports card paused after memory refusals", () => {
  /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
  it("keeps the paused notice and the whole failure, with its Retry, inside the card", () => {
    pausedCard();

    const notice = screen.getByTestId("widget-refresh-paused");
    const failure = screen.getByRole("alert");
    expectInsideCard(notice);
    expectInsideCard(failure);
    expectInsideCard(screen.getByRole("button", { name: "Retry" }));
    expect(failure.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      notice.getBoundingClientRect().top + 1,
    );
  });
});
