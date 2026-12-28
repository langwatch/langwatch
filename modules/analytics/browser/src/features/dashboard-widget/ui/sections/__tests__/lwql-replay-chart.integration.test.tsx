/**
 * @vitest-environment jsdom
 * The evidence chart analytics lends an insight card, over the real tRPC hooks: what it
 * asks the query door for, how it titles its axes, and what a refused reader is shown.
 * @see modules/insight/specs/insight-inbox.feature
 */

import type { LwqlReplayChartProps } from "@langwatch/analytics-client";
import { UiProcedureRefusal, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Vega does nothing useful under jsdom; the marker echoes the rows and the spec it was handed.
vi.mock("../langwatch-ql-widget-chart.tsx", () => ({
  default: ({
    rows,
    ariaLabel,
    vegaLiteSpec,
  }: {
    rows: readonly unknown[];
    ariaLabel: string;
    vegaLiteSpec?: Record<string, unknown>;
  }) => (
    <figure
      aria-label={ariaLabel}
      data-testid="replay-chart"
      data-spec={JSON.stringify(vegaLiteSpec)}
    >
      {JSON.stringify(rows)}
    </figure>
  ),
}));

import { StubAnalyticsHost } from "../../../../../testing.tsx";
import {
  NO_PROCEDURES,
  renderDashboards,
} from "../../../../dashboards/__tests__/render-dashboards.test-helpers.tsx";
import { LwqlReplayChart } from "../lwql-replay-chart.tsx";

const SQL =
  "SELECT count() AS errors FROM traces WHERE model = {model:String} " +
  "AND started_at >= {dashboard_context_period_start:DateTime}";
const WINDOW = {
  start: Date.UTC(2026, 6, 5),
  end: Date.UTC(2026, 7, 4),
  granularitySeconds: 86_400,
};
const ROWS = [{ errors: 42 }];
const RESULT = {
  columns: [{ name: "errors", type: "UInt64" }],
  rows: ROWS,
  statistics: { elapsedMs: 1, rowsRead: 1, bytesRead: 1 },
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: false,
};

function renderReplay({
  door,
  labels = {},
}: {
  door: () => Promise<unknown>;
  labels?: Pick<LwqlReplayChartProps, "yLabel" | "xLabel">;
}) {
  const runs: UiProcedureCall[] = [];
  renderDashboards({
    element: (
      <LwqlReplayChart
        sql={SQL}
        window={WINDOW}
        parameters={{ model: "gpt-5" }}
        name="Errors by day"
        {...labels}
      />
    ),
    host: new StubAnalyticsHost(),
    answer: (call) => {
      if (call.path !== "analytics.lwql.query") return NO_PROCEDURES(call);
      runs.push(call);
      return door();
    },
  });
  return { runs };
}

afterEach(cleanup);

describe("given an insight with a query and a window from Jul 5 to Aug 3", () => {
  describe("when a member opens the card", () => {
    /** @scenario "The card replays the query over the window it was filed with" */
    it("runs the statement as kept, with the window and values bound beside it", async () => {
      const { runs } = renderReplay({ door: () => Promise.resolve(RESULT) });

      expect(await screen.findByRole("figure", { name: "Errors by day" })).toHaveTextContent(
        JSON.stringify(ROWS),
      );
      expect(runs).toHaveLength(1);
      expect(runs[0]?.input).toEqual({
        projectId: "proj-1",
        sql: SQL,
        parameters: { model: "gpt-5" },
        timeWindow: { start: "2026-07-05T00:00:00.000Z", end: "2026-08-04T00:00:00.000Z" },
        granularitySeconds: 86_400,
      });
    });
  });
});

describe("given an insight whose query the reader may not run", () => {
  describe("when the card replays the query", () => {
    /** @scenario "A reader the query is refused for sees the refusal, not the numbers" */
    it("shows the refusal the query door gave and draws no chart", async () => {
      const { runs } = renderReplay({
        door: () => Promise.reject(new UiProcedureRefusal("lwql_not_permitted", 403)),
      });

      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await waitFor(() => expect(runs).toHaveLength(1));
      expect(screen.queryByTestId("replay-chart")).not.toBeInTheDocument();
    });
  });
});

describe("given an insight whose query returns an hourly bucket and a p95 in seconds", () => {
  const latency = {
    ...RESULT,
    columns: [
      { name: "bucket", type: "DateTime" },
      { name: "p95_seconds", type: "Float64" },
    ],
    rows: [{ bucket: "2026-07-05 00:00:00", p95_seconds: 1.2 }],
  };

  /** The axes as the chart was handed them. */
  async function axes(labels: Pick<LwqlReplayChartProps, "yLabel" | "xLabel"> = {}) {
    renderReplay({ door: () => Promise.resolve(latency), labels });
    const chart = await screen.findByRole("figure", { name: "Errors by day" });
    const spec = JSON.parse(chart.getAttribute("data-spec") ?? "{}");
    return { x: spec.encoding?.x, y: spec.encoding?.y };
  }

  describe("when Langy wrote a label for the chart", () => {
    /** @scenario "A chart shows Langy's axis label" */
    it("titles the value axis with Langy's words", async () => {
      const { y } = await axes({ yLabel: "Slowest answers (seconds)" });

      expect(y).toMatchObject({ field: "p95_seconds", title: "Slowest answers (seconds)" });
    });
  });

  describe("when it carries no label", () => {
    /** @scenario "A chart without a label shows the measure in words" */
    it("titles the value axis with the column's name in words", async () => {
      const { y } = await axes();

      expect(y).toMatchObject({ field: "p95_seconds", title: "p95 (seconds)" });
    });

    /** @scenario "The time axis has no title" */
    it("gives the time axis no title", async () => {
      const { x } = await axes();

      expect(x).toMatchObject({ field: "bucket", type: "temporal", title: null });
    });
  });
});
