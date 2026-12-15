/**
 * @vitest-environment jsdom
 * A builder graph on Reports refused for memory on three refreshes in a row stops polling and
 * says so; an answer or another failure in between starts the count over.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const { useQueryMock, refetchFailedMock } = vi.hoisted(() => ({
  useQueryMock: vi.fn(),
  refetchFailedMock: vi.fn(),
}));

vi.mock("../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    analytics: {
      getTimeseries: { useQuery: (...args: unknown[]) => useQueryMock(...args) },
    },
    topics: { getTopicCounts: { useQuery: () => ({ data: undefined }) } },
    useUtils: () => ({
      analytics: {
        getTimeseries: { refetch: refetchFailedMock },
        topUsedDocuments: { refetch: vi.fn() },
        feedbacks: { refetch: vi.fn() },
      },
    }),
  },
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

const summaryGraph: CustomGraphInput = {
  ...lineGraph,
  graphId: "llmCallsSummary",
  graphType: "summary",
};

const FIRST_DAY = { startDate: "2026-01-01T00:00:00.000Z", endDate: "2026-01-02T00:00:00.000Z" };
const SECOND_DAY = { startDate: "2026-01-02T00:00:00.000Z", endDate: "2026-01-03T00:00:00.000Z" };

/** Reports over a fixed period, as the address names it. */
const reportsHost = (period = FIRST_DAY) =>
  new StubAnalyticsHost({ route: { params: {}, query: period } });

const graph = (input: CustomGraphInput = lineGraph, period = FIRST_DAY) => (
  <AnalyticsTestHarness host={reportsHost(period)}>
    <DashboardRefetchIntervalContext.Provider value={MINUTE}>
      <CustomGraph input={input} />
    </DashboardRefetchIntervalContext.Provider>
  </AnalyticsTestHarness>
);

/** Renders once per outcome, as React Query re-renders after each refresh settles. */
function refreshThrough(
  outcomes: Outcome[],
  input: CustomGraphInput = lineGraph,
): (el: React.ReactElement) => void {
  useQueryMock.mockReturnValue(stateAfter([]));
  const view = render(graph(input));
  for (let count = 1; count <= outcomes.length; count++) {
    useQueryMock.mockReturnValue(stateAfter(outcomes.slice(0, count)));
    view.rerender(graph(input));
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
  refetchFailedMock.mockReset();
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

  describe("when a paused summary, which has no Retry of its own, is retried", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("runs its failed read again from Retry now", () => {
      refreshThrough([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }], summaryGraph);

      fireEvent.click(screen.getByRole("button", { name: "Retry now" }));

      expect(refetchFailedMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a paused chart already shows its failure with a Retry", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("offers that one Retry, not a second", () => {
      refreshThrough([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }]);

      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry now" })).not.toBeInTheDocument();
    });
  });

  describe("when a paused chart still shows an earlier answer with its refresh-failed badge", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("offers that badge's Retry, not a second", () => {
      refreshThrough([ANSWER, { error: MEMORY }, { error: MEMORY }, { error: MEMORY }]);

      expect(screen.getByText(PAUSED)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry loading chart data" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry now" })).not.toBeInTheDocument();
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

  describe("when the graph switches to another query whose cached read was refused", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("counts that query's refusals from its own start, and keeps polling", () => {
      const rerender = refreshThrough([{ error: MEMORY }, { error: MEMORY }]);
      const otherQuery: CustomGraphInput = {
        ...lineGraph,
        series: [
          {
            name: "Users",
            metric: "metadata.user_id",
            aggregation: "cardinality",
            colorSet: "colors",
          },
        ],
      };

      useQueryMock.mockReturnValue(
        stateAfter([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }]),
      );
      rerender(graph(otherQuery));

      expect(lastRefetchInterval()).toBe(MINUTE);
      expect(screen.queryByText(PAUSED)).not.toBeInTheDocument();
    });
  });

  describe("when the member picks another period whose cached read was refused", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("counts that period's refusals from its own start, and keeps polling", () => {
      const rerender = refreshThrough([{ error: MEMORY }, { error: MEMORY }]);

      useQueryMock.mockReturnValue(
        stateAfter([{ error: MEMORY }, { error: MEMORY }, { error: MEMORY }]),
      );
      rerender(graph(lineGraph, SECOND_DAY));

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
