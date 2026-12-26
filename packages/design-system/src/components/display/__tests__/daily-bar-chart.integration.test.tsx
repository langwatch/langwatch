// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { DailyBarChart, dailyBarShares } from "../daily-bar-chart.tsx";

afterEach(cleanup);

describe("DailyBarChart", () => {
  /** @scenario "Each day is drawn against the busiest day" */
  it("draws each day against the busiest, a small day still visible and an empty day flat", () => {
    expect(dailyBarShares([100, 1, 0])).toEqual([1, 0.04, 0]);
    renderWithDesignSystem(
      <DailyBarChart
        bars={[
          { value: 100, title: "1 Nov: 100 events" },
          { value: 1, title: "2 Nov: 1 event" },
          { value: 0, title: "3 Nov: 0 events" },
        ]}
        axis={["1 Nov", "3 Nov"]}
        summary="Events per day"
      />,
    );
    const bars = screen.getAllByTestId("daily-bar");
    expect(bars).toHaveLength(3);
    expect(bars[0]).not.toHaveAttribute("data-empty");
    expect(bars[1]).not.toHaveAttribute("data-empty");
    expect(bars[2]).toHaveAttribute("data-empty", "true");
  });

  /** @scenario "Hovering a bar names its day and the axis labels the month" */
  it("titles each bar, labels the axis and reads the summary aloud", async () => {
    renderWithDesignSystem(
      <DailyBarChart
        bars={Array.from({ length: 30 }, (_, index) => ({
          value: index + 1,
          title: `${index + 1} Nov: ${index + 1} events`,
        }))}
        axis={["1 Nov", "15 Nov", "30 Nov"]}
        axisMiddleBar={14}
        summary="Events per day this month, from 1 Nov."
        data-testid="month-chart"
      />,
    );
    expect(screen.getByTestId("month-chart")).toBeInTheDocument();
    const bar = screen.getAllByTestId("daily-bar")[2]!;
    expect(bar).toHaveAttribute("aria-label", "3 Nov: 3 events");
    await userEvent.setup().hover(bar);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("3 Nov: 3 events");
    const middle = Number.parseFloat(getComputedStyle(screen.getByText("15 Nov")).left);
    expect(middle).toBeCloseTo((14.5 / 30) * 100);
    expect(screen.getByText("Events per day this month, from 1 Nov.")).toBeInTheDocument();
  });

  /** @scenario "A rate fills the chart at its own top, each bar in its own colour" */
  it("draws a rate against its own top with a colour per bar", () => {
    expect(dailyBarShares([1, 0.8, 0], 1)).toEqual([1, 0.8, 0]);
    renderWithDesignSystem(
      <DailyBarChart
        bars={[
          { value: 1, title: "10:00: 100%", color: "green.solid" },
          { value: 0.8, title: "11:00: 80%", color: "orange.solid" },
          { value: 0, title: "12:00: nothing judged" },
        ]}
        axis={["10:00", "12:00"]}
        summary="Pass rate per hour"
        max={1}
      />,
    );
    const bars = screen.getAllByTestId("daily-bar");
    expect(bars[0]).toHaveAttribute("data-share", "1");
    expect(bars[1]).toHaveAttribute("data-share", "0.8");
    expect(bars[2]).toHaveAttribute("data-empty", "true");
  });

  /** @scenario "A rate of 0 draws a sliver, a day without a rate draws nothing" */
  it("keeps a bar for a 0 that is a result, and it can be opened", () => {
    const onBarClick = vi.fn();
    renderWithDesignSystem(
      <DailyBarChart
        bars={[
          { value: 0, title: "10:00: 0%", color: "orange.solid", isResult: true },
          { value: 0, title: "11:00: nothing judged" },
        ]}
        axis={["10:00", "11:00"]}
        summary="Pass rate per hour"
        max={1}
        onBarClick={onBarClick}
      />,
    );
    const bars = screen.getAllByTestId("daily-bar");
    expect(Number(bars[0]?.getAttribute("data-share"))).toBeGreaterThan(0);
    expect(bars[0]).not.toHaveAttribute("data-empty");
    expect(bars[1]).toHaveAttribute("data-empty", "true");
    fireEvent.click(screen.getByRole("button", { name: "10:00: 0%" }));
    expect(onBarClick).toHaveBeenCalledWith({ index: 0 });
  });

  /** @scenario "A marked bar shows its mark and a clickable bar opens what it counts" */
  it("marks a bar and opens the clicked one", () => {
    const onBarClick = vi.fn();
    renderWithDesignSystem(
      <DailyBarChart
        bars={[
          { value: 3, title: "1 Dec: 3 judged" },
          { value: 5, title: "2 Dec: 5 judged", marker: "v8" },
        ]}
        axis={["1 Dec", "2 Dec"]}
        summary="Judged per day"
        onBarClick={onBarClick}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "2 Dec: 5 judged" }));
    expect(onBarClick).toHaveBeenCalledWith({ index: 1 });
    expect(screen.getByTestId("daily-bar-marker")).toHaveTextContent("v8");
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});
