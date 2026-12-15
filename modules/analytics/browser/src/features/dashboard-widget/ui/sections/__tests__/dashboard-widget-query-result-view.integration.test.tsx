/**
 * @vitest-environment jsdom
 * @see specs/lwql/slow-queries.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 *
 * The widget editor's query result shows the server's SLOW_QUERY note above the rows, in the
 * words the CLI and the REST API carry.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { OUTSIDE_DATA_FROM_ERROR } from "../../../../dashboards/model/board-data-from.ts";
import type { QueryLastRun } from "../../../behavior/use-dashboard-widget-executor.ts";
import { DashboardWidgetQueryResultView } from "../dashboard-widget-query-result-view.tsx";

const NOTE =
  "Slow query: the database spent 12.4 s on it and read 4.2 GB in 310,000,000 rows. To make it faster: 1) Leave spans.CapturedInput out until other filters have narrowed the rows.";

function runWith(diagnostics: readonly Record<string, unknown>[]): QueryLastRun {
  return {
    ranAt: 0,
    result: {
      columns: [{ name: "n", type: "UInt64" }],
      rows: [{ n: 3 }],
      statistics: { elapsedMs: 12_400 },
      diagnostics,
      followsTimeWindow: true,
      followsGranularity: false,
    },
  };
}

const renderView = (run: QueryLastRun) =>
  render(
    <DesignSystemProvider>
      <DashboardWidgetQueryResultView run={run} />
    </DesignSystemProvider>,
  );

afterEach(cleanup);

describe("given a query run in the widget editor", () => {
  describe("when the server answered with a SLOW_QUERY note", () => {
    /** @scenario "The widget editor shows the SLOW_QUERY note above the query's rows" */
    it("shows the note's words in a warning above the rows", () => {
      renderView(runWith([{ code: "SLOW_QUERY", message: NOTE }]));

      const note = screen.getByTestId("slow-query-note");
      expect(note.textContent).toContain("Slow query");
      expect(note.textContent).toContain(NOTE);
      expect(screen.getByRole("region", { name: "Query result rows" })).toBeTruthy();
    });
  });

  describe("when the run earned no SLOW_QUERY note", () => {
    it("shows the rows with no warning", () => {
      renderView(
        runWith([{ code: "UNBOUNDED_TIME_RANGE", message: "spans was read with no range." }]),
      );

      expect(screen.queryByTestId("slow-query-note")).toBeNull();
    });
  });
});

describe("given a query run that names data outside the board's Data from", () => {
  /** @scenario "A widget can narrow inside Data from, never reach past it" */
  it("says so in words, with no error code", () => {
    renderView({ ranAt: 0, error: OUTSIDE_DATA_FROM_ERROR });

    expect(screen.getByText(OUTSIDE_DATA_FROM_ERROR.title)).toBeVisible();
    expect(screen.getByText(OUTSIDE_DATA_FROM_ERROR.message)).toBeVisible();
    expect(screen.queryByText(/dashboard_widget_outside_data_from/)).toBeNull();
  });
});
