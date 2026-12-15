/**
 * @vitest-environment jsdom
 * A builder graph on Reports refused for memory on three refreshes in a row stops polling and
 * says so; an answer or another failure in between starts the count over.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */
import { cleanup, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const { useQueryMock } = vi.hoisted(() => ({ useQueryMock: vi.fn() }));

vi.mock("../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    analytics: {
      getTimeseries: { useQuery: (...args: unknown[]) => useQueryMock(...args) },
    },
    topics: { getTopicCounts: { useQuery: () => ({ data: undefined }) } },
    useUtils: () => ({
      analytics: {
        getTimeseries: { refetch: vi.fn() },
        topUsedDocuments: { refetch: vi.fn() },
        feedbacks: { refetch: vi.fn() },
      },
    }),
  },
}));

vi.mock("../../../behavior/use-filter-params.ts", () => ({
  useFilterParams: () => ({
    filterParams: { projectId: "project-1", startDate: 0, endDate: 1, filters: {} },
    queryOpts: { enabled: true },
  }),
}));

import { DashboardRefetchIntervalContext } from "../../../behavior/use-dashboard-auto-refresh.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../testing.tsx";
import { CustomGraph, type CustomGraphInput } from "../custom-graph.tsx";

const MINUTE = 60_000;
const PAUSED = "Auto-refresh is paused for this widget after repeated memory errors.";

const handled = (code: string, httpStatus: number) => ({
  message: code,
  data: { httpStatus, error: { code, httpStatus, fault: "customer" } },
});
const MEMORY = handled("query_memory_exceeded", 422);
const TIMEOUT = handled("query_timeout", 504);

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
  includePrevious: true,
  timeScale: 1,
};

type Outcome = { error: unknown } | { data: { currentPeriod: []; previousPeriod: [] } };
const ANSWER: Outcome = { data: { currentPeriod: [], previousPeriod: [] } };

/** The query's state after `outcomes`, one per refresh, with React Query's update stamps. */
function stateAfter(outcomes: Outcome[]) {
  let errorUpdatedAt = 0;
  let dataUpdatedAt = 0;
  let data: unknown;
  let error: unknown = null;
  outcomes.forEach((outcome, index) => {
    const at = (index + 1) * MINUTE;
    if ("error" in outcome) {
      errorUpdatedAt = at;
      error = outcome.error;
    } else {
      dataUpdatedAt = at;
      data = outcome.data;
      error = null;
    }
  });
  return {
    data,
    error,
    errorUpdatedAt,
    dataUpdatedAt,
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  };
}

const graph = () => (
  <AnalyticsTestHarness host={new StubAnalyticsHost()}>
    <DashboardRefetchIntervalContext.Provider value={MINUTE}>
      <CustomGraph input={lineGraph} />
    </DashboardRefetchIntervalContext.Provider>
  </AnalyticsTestHarness>
);

/** Renders once per outcome, as React Query re-renders after each refresh settles. */
function refreshThrough(outcomes: Outcome[]): (el: React.ReactElement) => void {
  useQueryMock.mockReturnValue(stateAfter([]));
  const view = render(graph());
  for (let count = 1; count <= outcomes.length; count++) {
    useQueryMock.mockReturnValue(stateAfter(outcomes.slice(0, count)));
    view.rerender(graph());
  }
  return view.rerender;
}

/** The poll interval the charted read was last given. */
function lastRefetchInterval(): unknown {
  const options = useQueryMock.mock.calls.at(-1)?.[1] as { refetchInterval: unknown };
  return options.refetchInterval;
}

beforeEach(() => {
  useQueryMock.mockReset();
});

afterEach(cleanup);

describe("given a builder graph on Reports with auto-refresh on", () => {
  describe("when its read is refused for memory on three refreshes in a row", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("stops polling and says so", () => {
      refreshThrough([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }]);

      expect(lastRefetchInterval()).toBe(false);
      expect(screen.getByText(PAUSED)).toBeInTheDocument();
    });
  });

  describe("when a paused graph is retried and answers", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("polls again", () => {
      refreshThrough([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }, ANSWER]);

      expect(lastRefetchInterval()).toBe(MINUTE);
      expect(screen.queryByText(PAUSED)).not.toBeInTheDocument();
    });
  });

  describe("when another failure or an answer comes between its memory refusals", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("keeps polling", () => {
      refreshThrough([{ error: MEMORY }, { error: TIMEOUT }, ANSWER, { error: MEMORY }]);

      expect(lastRefetchInterval()).toBe(MINUTE);
      expect(screen.queryByText(PAUSED)).not.toBeInTheDocument();
    });
  });
});
