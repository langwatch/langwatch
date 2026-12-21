import "@testing-library/jest-dom/vitest";
/**
 * The metrics strip above a single run's table: evaluators side by side, then cost and latency.
 *
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { singleRunMetricsOf } from "../../../../model/batch-evaluation-results.single-run-metrics.ts";
import { SingleRunMetricsStrip } from "../single-run-metrics.tsx";

const result = (evaluatorId: string, evaluatorName: string, score: number) => ({
  evaluatorId,
  evaluatorName,
  status: "processed",
  score,
  cost: null,
});

const rows = [0.2, 0.6, 1].map((score, index) => ({
  index,
  datasetEntry: { input: `question ${index + 1}` },
  targets: {
    t1: {
      output: { output: `answer ${index + 1}` },
      cost: 0.01 * (index + 1),
      duration: 100 * (index + 1),
      evaluatorResults: [result("judge", "Judge", score), result("length", "Length", score * 10)],
    },
  },
}));

/** Every metric here grows 1:2:3 across rows, so its average sits on the middle row's dot. */
const expectAverageLineBehindDots = (strip: HTMLElement) => {
  const line = within(strip).getByTestId("metric-average-line");
  const dots = within(strip).getAllByTestId("metric-dot");
  expect(line.getAttribute("y1")).toBe(line.getAttribute("y2"));
  expect(line.getAttribute("y1")).toBe(dots[1]!.getAttribute("cy"));
  expect(line.compareDocumentPosition(dots[0]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
};

describe("SingleRunMetricsStrip", () => {
  afterEach(cleanup);

  /** @scenario "A single run with one target shows every evaluator, cost and latency above the table" */
  it("shows each evaluator side by side, then cost and latency, each with a dot per row", () => {
    const metrics = singleRunMetricsOf({ rows, targetId: "t1" });
    const { rerender } = renderWithDesignSystem(
      <SingleRunMetricsStrip metrics={metrics} visible />,
    );

    const evaluators = screen.getByTestId("single-run-metrics-evaluators");
    for (const [id, average] of [
      ["judge", "0.6"],
      ["length", "6"],
    ] as const) {
      const column = within(evaluators).getByTestId(`single-run-metric-${id}`);
      expect(within(column).getAllByTestId("metric-dot")).toHaveLength(3);
      expect(within(column).getByTestId("metric-average")).toHaveTextContent(average);
      const strip = column.querySelector("svg");
      expectAverageLineBehindDots(column);
      expect(strip?.compareDocumentPosition(within(column).getByTestId("metric-average"))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }

    const cost = screen.getByTestId("single-run-metrics-cost");
    expect(within(cost).getAllByTestId("metric-dot")).toHaveLength(3);
    expect(within(cost).getByTestId("metric-average")).toHaveTextContent("$0.02");
    expectAverageLineBehindDots(cost);
    const latency = screen.getByTestId("single-run-metrics-latency");
    expect(within(latency).getAllByTestId("metric-dot")).toHaveLength(3);
    expect(within(latency).getByTestId("metric-average")).toHaveTextContent("200ms");
    expectAverageLineBehindDots(latency);

    rerender(<SingleRunMetricsStrip metrics={metrics} visible={false} />);
    expect(screen.queryByTestId("single-run-metrics")).not.toBeInTheDocument();
  });

  /** @scenario "Hovering a dot shows the row's summary with the metric's value" */
  it("shows the row number, its input and output and the evaluator's value when a dot is hovered", async () => {
    const metrics = singleRunMetricsOf({ rows, targetId: "t1" });
    const onSelectRow = vi.fn();
    renderWithDesignSystem(
      <SingleRunMetricsStrip metrics={metrics} visible onSelectRow={onSelectRow} />,
    );

    const judge = screen.getByTestId("single-run-metric-judge");
    const secondRowDot = within(judge)
      .getAllByTestId("metric-dot")
      .find((dot) => dot.getAttribute("data-row-index") === "1")!;
    await userEvent.hover(secondRowDot);

    const summary = await screen.findByTestId("metric-dot-summary");
    expect(summary).toHaveTextContent("Row 2");
    expect(summary).toHaveTextContent("Judge: 0.6");
    expect(summary).toHaveTextContent("question 2");
    expect(summary).toHaveTextContent("answer 2");

    await userEvent.click(secondRowDot);
    expect(onSelectRow).toHaveBeenCalledWith(1);
  });
});
