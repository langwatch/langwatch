/**
 * A time series chart's axis labels are small print beside the figures they label, measured in
 * real Chromium, which jsdom cannot lay out.
 * @see packages/design-system/specs/time-series-chart.feature
 */
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TimeSeriesChart } from "../../src/components/display/time-series-chart.tsx";
import { renderWithDesignSystem } from "../../src/testing/index.tsx";

afterEach(cleanup);

describe("time series chart ticks", () => {
  /** @scenario The axis labels are small print beside the figures they label */
  it("draws its axis labels at 11px", async () => {
    renderWithDesignSystem(
      <div style={{ width: 900 }}>
        <TimeSeriesChart
          label="Judged per day"
          series={[
            {
              name: "Judged",
              points: [
                { label: "Tue 15 Dec", value: 0 },
                { label: "Wed 16 Dec", value: 300 },
                { label: "Thu 17 Dec", value: 600 },
              ],
            },
          ]}
          formatValue={({ value }) => String(value)}
          data-testid="chart"
        />
      </div>,
    );
    const ticks = await waitFor(() => {
      const found = [
        ...document.querySelectorAll<SVGTextElement>(".recharts-cartesian-axis-tick-value"),
      ];
      expect(found.length).toBeGreaterThan(0);
      return found;
    });
    for (const tick of ticks) {
      expect(getComputedStyle(tick).fontSize).toBe("11px");
    }
  });
});
