/**
 * @vitest-environment jsdom
 * A saved query chart on Reports refused for memory on three refreshes in a row runs no more on
 * the refresh clock, says so, and runs again on Retry now.
 * @see specs/analytics/dashboard-widget-resilience.feature
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mutateMock, chartQueryMock } = vi.hoisted(() => ({
  mutateMock: vi.fn(),
  chartQueryMock: vi.fn(),
}));

vi.mock("../../../../../behavior/analytics-api.ts", () => ({
  analyticsApi: {
    analytics: {
      savedWorkbenchCharts: {
        getById: { useQuery: () => chartQueryMock() },
        run: { useMutation: () => ({ mutate: mutateMock, data: undefined, error: null }) },
      },
    },
  },
}));

vi.mock("../langwatch-ql-widget-chart.tsx", () => ({
  default: () => <div data-testid="widget-chart" />,
}));

import { DashboardRefetchIntervalContext } from "../../../../../behavior/use-dashboard-auto-refresh.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../../../testing.tsx";
import { DashboardRefreshedAtContext } from "../../../../../ui/sections/use-dashboard-auto-refresh.ts";
import { LangWatchQLDashboardWidget } from "../langwatch-ql-dashboard-widget.tsx";

const MINUTE = 60_000;
const PAUSED = "Auto-refresh is paused for this widget after repeated memory errors.";

/** The tRPC envelope a memory refusal rides in. */
const memoryRefusal = {
  message: "query_memory_exceeded",
  data: { error: { code: "query_memory_exceeded", httpStatus: 422, fault: "customer" } },
};
const timeout = {
  message: "query_timeout",
  data: { error: { code: "query_timeout", httpStatus: 504, fault: "platform" } },
};

/** Reports over a fixed period, as the address names it. */
const reports = new StubAnalyticsHost({
  route: {
    params: {},
    query: { startDate: "2026-01-01T00:00:00.000Z", endDate: "2026-01-02T00:00:00.000Z" },
  },
});

const chartAt = (tick: number) => (
  <AnalyticsTestHarness host={reports}>
    <DashboardRefetchIntervalContext.Provider value={MINUTE}>
      <DashboardRefreshedAtContext.Provider value={tick * MINUTE}>
        <LangWatchQLDashboardWidget chartId="chart_1" projectId="project_1" name="Top asks" />
      </DashboardRefreshedAtContext.Provider>
    </DashboardRefetchIntervalContext.Provider>
  </AnalyticsTestHarness>
);

/** Answers the latest run with `error`. */
function refuseLatestRun(error: unknown) {
  act(() => {
    mutateMock.mock.calls.at(-1)?.[1]?.onError?.(error);
  });
}

/** Mounts at tick 1 and refuses the run at each of `errors`, one refresh each. */
async function refreshThrough(errors: unknown[]) {
  const view = render(chartAt(1));
  for (const [index, error] of errors.entries()) {
    if (index > 0) view.rerender(chartAt(index + 1));
    await waitFor(() => expect(mutateMock).toHaveBeenCalledTimes(index + 1));
    refuseLatestRun(error);
  }
  return view;
}

beforeEach(() => {
  mutateMock.mockReset();
  chartQueryMock.mockReset();
  chartQueryMock.mockReturnValue({
    data: { id: "chart_1", name: "Top asks", definition: { vegaLiteSpec: undefined } },
    error: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("given a saved query chart on Reports with auto-refresh on", () => {
  describe("when its run is refused for memory on three refreshes in a row", () => {
    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("does not run it at the next refresh, and says so", async () => {
      const view = await refreshThrough([memoryRefusal, memoryRefusal, memoryRefusal]);

      view.rerender(chartAt(4));

      expect(mutateMock).toHaveBeenCalledTimes(3);
      expect(screen.getByText(PAUSED)).toBeTruthy();
    });

    /** @scenario "Saved query charts and builder graphs on Reports pause the same way" */
    it("runs it again on Retry now", async () => {
      const view = await refreshThrough([memoryRefusal, memoryRefusal, memoryRefusal]);
      view.rerender(chartAt(4));

      fireEvent.click(screen.getByRole("button", { name: "Retry now" }));

      expect(mutateMock).toHaveBeenCalledTimes(4);
    });
  });

  describe("when another failure comes between its memory refusals", () => {
    /** @scenario "Only memory refusals in a row pause a widget" */
    it("keeps running it at each refresh", async () => {
      const view = await refreshThrough([memoryRefusal, memoryRefusal, timeout, memoryRefusal]);

      view.rerender(chartAt(5));

      await waitFor(() => expect(mutateMock).toHaveBeenCalledTimes(5));
      expect(screen.queryByText(PAUSED)).toBeNull();
    });
  });
});
