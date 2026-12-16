/**
 * Real Chromium: an open results page rests once drawn, so it stays free for input and
 * navigation, and a live run's new results change only what they touch.
 * Spec: experiment-results-large-runs.feature
 */

import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";
import { cleanup, waitFor, within } from "@testing-library/react";
import { Profiler, type ReactNode, startTransition, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { transformBatchEvaluationData } from "../../batch-evaluation-results.types.ts";
import {
  BatchEvaluationResultsTable,
  DEFAULT_HIDDEN_COLUMNS,
} from "../batch-evaluation-results-table.tsx";
import { ComparisonCharts } from "../comparison-charts.tsx";

const ROWS = 50;
const TARGETS = ["target-a", "target-b", "target-c", "target-d"];
const EVALUATOR = { evaluator: "exact_match", name: "exact_match", status: "processed" as const };
const HIDDEN_COLUMNS = new Set(DEFAULT_HIDDEN_COLUMNS);
const NO_COLORS = {};

/** A run of 50 rows over four targets, scored over its first `scoredRows` rows. */
const resultsOf = ({ runId = "run-1", scoredRows = ROWS } = {}) => {
  const cells = Array.from({ length: ROWS }, (_, index) =>
    TARGETS.map((targetId) => ({ index, targetId })),
  ).flat();
  const run: ExperimentRunWithItems = {
    experimentId: "experiment-1",
    runId,
    projectId: "project-1",
    repeat: null,
    targets: TARGETS.map((id) => ({ id, name: id, type: "prompt" })),
    dataset: cells.map((cell) => ({
      ...cell,
      entry: { question: `Customer ${cell.index} asks about the refund policy. `.repeat(3) },
      predicted: { output: `Refunds are accepted within 30 days for ${cell.index}. `.repeat(12) },
      cost: 0.0012,
      duration: 900,
    })),
    evaluations: cells
      .filter((cell) => cell.index < scoredRows)
      .map((cell) => ({ ...cell, ...EVALUATOR, score: cell.index / ROWS, passed: true })),
    timestamps: { createdAt: 1_000, updatedAt: 2_000, finishedAt: 2_000 },
    completeness: {
      complete: true,
      dataset: { received: cells.length, expected: null },
      evaluations: { received: cells.length, expected: null },
    },
  };
  return transformBatchEvaluationData(run);
};

const finished = resultsOf();
const compared = ["run-1", "run-2"].map((runId) => ({
  runId,
  runName: runId,
  color: "red",
  isLoading: false,
  data: resultsOf({ runId }),
}));

/** A slow machine may still be drawing the scroll itself. */
const MOST_COMMITS_AT_REST = 3;

const SLOW_ITEMS = 60;
/** One of many items of the page being navigated to: 2 ms of rendering each. */
const SlowItem = () => {
  const until = performance.now() + 2;
  while (performance.now() < until);
  return <i />;
};

let commits = 0;
/** A results page beside a navigation rendered as a transition, as the router renders one. */
const PageWithNavigation = ({ children }: { children: ReactNode }) => {
  const [isNextPage, setIsNextPage] = useState(false);
  return (
    <>
      <button type="button" onClick={() => startTransition(() => setIsNextPage(true))}>
        Go to the next page
      </button>
      {isNextPage && (
        <section aria-label="Next page">
          {Array.from({ length: SLOW_ITEMS }, (_, index) => (
            <SlowItem key={index} />
          ))}
        </section>
      )}
      <Profiler id="results" onRender={() => (commits += 1)}>
        <div style={{ height: 720 }}>{children}</div>
      </Profiler>
    </>
  );
};

const pageOf = (data: typeof finished, comparisonData: typeof compared | null = null) => (
  <PageWithNavigation>
    <BatchEvaluationResultsTable
      data={data}
      comparisonData={comparisonData}
      hiddenColumns={HIDDEN_COLUMNS}
      targetColors={NO_COLORS}
    />
  </PageWithNavigation>
);

const passMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Opens the table and scrolls it, the first thing that renders it again after it is drawn. */
const openAndScroll = async (comparisonData: typeof compared | null = null) => {
  const view = renderWithDesignSystem(pageOf(finished, comparisonData));
  await waitFor(() =>
    expect(view.container.querySelectorAll("tbody tr[data-index]").length).toBeGreaterThan(0),
  );
  view.container.querySelector("table")!.parentElement!.scrollTop = 400;
  await passMs(1_500);
  return view;
};

const commitsWithin = async (ms: number) => {
  commits = 0;
  await passMs(ms);
  return commits;
};

afterEach(() => {
  cleanup();
  commits = 0;
});

describe("an open results table", () => {
  describe("given a finished run that was scrolled and is now left alone", () => {
    /** @scenario "A results table left alone does not render again" */
    it("does not render again", async () => {
      await openAndScroll();

      expect(await commitsWithin(2_000)).toBeLessThan(MOST_COMMITS_AT_REST);
    });

    /** @scenario "Moving to another page from a results table completes" */
    it("lets a navigation away from it complete", async () => {
      const view = await openAndScroll();

      view.getByText("Go to the next page").click();

      await waitFor(() => expect(view.getByLabelText("Next page")).toBeTruthy(), {
        timeout: 8_000,
      });
    });
  });

  describe("given two compared runs that were scrolled and are now left alone", () => {
    /** @scenario "A comparison of runs left alone does not render again" */
    it("does not render again", async () => {
      await openAndScroll(compared);

      expect(await commitsWithin(2_000)).toBeLessThan(MOST_COMMITS_AT_REST);
    });
  });

  describe("given a live run whose reader has a cell expanded", () => {
    /** @scenario "A live run's new results leave the drawn cells in place" */
    it("keeps the cells, the headers and the expanded cell when a result arrives", async () => {
      const view = renderWithDesignSystem(pageOf(resultsOf({ scoredRows: 1 })));
      const cells = await view.findAllByTestId("target-cell-target-a");
      const header = view.container.querySelector("thead th:last-child > *")!;
      within(cells[0]!)
        .getByText(/Refunds are accepted/)
        .click();
      const drawnAverage = header.textContent;
      const secondRow = view.container.querySelector('tr[data-index="1"]')!;
      expect(secondRow.textContent).not.toContain("0.02");
      const backdrop = await view.findByTestId("expanded-cell-backdrop");

      view.rerender(pageOf(resultsOf({ scoredRows: 2 })));
      await passMs(1_000);

      expect(secondRow.textContent).toContain("0.02");
      expect(header.textContent).not.toBe(drawnAverage);
      expect({
        isCellKept: cells[0]!.isConnected,
        isHeaderKept: header.isConnected,
        isExpandedCellOpen: backdrop.isConnected,
      }).toEqual({ isCellKept: true, isHeaderKept: true, isExpandedCellOpen: true });
    });
  });
});

/** A live run's one target over `indices`, the dataset rows that have landed so far. */
const landedRows = ({ runId = "run-1", indices }: { runId?: string; indices: number[] }) => {
  const run: ExperimentRunWithItems = {
    experimentId: "experiment-1",
    runId,
    projectId: "project-1",
    repeat: null,
    targets: [{ id: "target-a", name: "target-a", type: "prompt" }],
    dataset: indices.map((index) => ({
      index,
      targetId: "target-a",
      entry: { question: `Question of row ${index}`, topic: "refunds" },
      predicted: { output: `Answer of row ${index}. `.repeat(40) },
      cost: 0.001,
      duration: 900,
    })),
    evaluations: [],
    timestamps: { createdAt: 1_000, updatedAt: 2_000 },
    completeness: {
      complete: false,
      dataset: { received: indices.length, expected: 5 },
      evaluations: { received: 0, expected: null },
    },
  };
  return transformBatchEvaluationData(run);
};

const landedPage = ({
  indices,
  isComparing,
  groupBy,
}: {
  indices: number[];
  isComparing: boolean;
  groupBy?: string;
}) => {
  const runIds = ["run-1", "run-2"];
  return (
    <div style={{ height: 720 }}>
      <BatchEvaluationResultsTable
        data={landedRows({ indices })}
        comparisonData={
          isComparing
            ? runIds.map((runId) => ({
                runId,
                runName: runId,
                color: "red",
                isLoading: false,
                data: landedRows({ runId, indices }),
              }))
            : null
        }
        hiddenColumns={HIDDEN_COLUMNS}
        targetColors={NO_COLORS}
        groupBy={groupBy ?? null}
      />
    </div>
  );
};

describe("a live run whose rows land out of order", () => {
  const expandedText = () =>
    document.querySelector("[data-testid=expanded-cell-backdrop] + div")?.textContent;

  describe("given the reader has row 3's answer open when row 2 lands", () => {
    /** @scenario "An expanded cell stays on its row when an earlier row lands" */
    it.each([
      { table: "single run", isComparing: false },
      { table: "comparison", isComparing: true },
      { table: "grouped comparison", isComparing: true, groupBy: "topic" },
    ])("keeps the $table table's expanded cell on row 3", async ({ isComparing, groupBy }) => {
      const pageWith = (indices: number[]) => landedPage({ indices, isComparing, groupBy });
      const view = renderWithDesignSystem(pageWith([0, 1, 3]));
      const answers = await view.findAllByText(/Answer of row 3/);
      answers[0]!.click();
      await view.findByTestId("expanded-cell-backdrop");

      view.rerender(pageWith([0, 1, 2, 3]));
      await view.findAllByText(/Answer of row 2/);

      expect(expandedText()).toContain("Answer of row 3");
    });
  });
});

describe("the results charts", () => {
  describe("given a live run whose results keep arriving", () => {
    /** @scenario "A live run's new results redraw the charts without animating them" */
    it("settles at once after a new result", async () => {
      const chartsOf = (scoredRows: number) => (
        <ComparisonCharts
          comparisonData={[{ ...compared[0]!, data: resultsOf({ scoredRows }) }]}
          isVisible
          onVisibilityChange={() => undefined}
        />
      );
      const view = renderWithDesignSystem(chartsOf(10));
      const barsOf = () =>
        [...view.container.querySelectorAll(".recharts-bar-rectangle path")].map((bar) =>
          bar.getAttribute("d"),
        );
      await waitFor(() => expect(barsOf().length).toBeGreaterThan(0));
      await passMs(2_000);
      const before = barsOf();

      view.rerender(chartsOf(40));
      await waitFor(() => expect(barsOf()).not.toEqual(before));
      const first = barsOf();
      await passMs(1_500);

      expect(barsOf()).toEqual(first);
    });
  });
});
