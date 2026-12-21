import "@testing-library/jest-dom/vitest";
import type { UiHostProject } from "@langwatch/browser-host/use-organization-team-project";
/**
 * When the results page shows the single-run metrics strip, and when it keeps its bar charts.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 *
 * @vitest-environment jsdom
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureAnswer } from "@langwatch/browser/testing-transport";
import { datasetClient } from "@langwatch/dataset-client";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WHOLE_RUN_COMPLETENESS } from "../../../../__tests__/run-completeness.fixture.ts";
import { experimentApi } from "../../../../behavior/experiment-api.ts";
import type { ExperimentRow } from "../../../../model/experiment-api-map.ts";
import { BatchEvaluationResults } from "../batch-evaluation-results.tsx";

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("../../../../behavior/result-feedback-scope.tsx", () => ({
  ResultFeedbackScope: ({ children }: { children: unknown }) => children,
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { runId: "run-1" }, pathname: "/", push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-run-dataset-versions.ts", () => ({
  useRunDatasetVersions: () => ({}),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-show-comparison-leaderboard.ts", () => ({
  useShowComparisonLeaderboard: () => false,
}));

/** A finished run over two rows, every target scored by one judge, with costs and durations. */
const runWith = ({
  targetCount,
  runId = "run-1",
}: {
  targetCount: number;
  runId?: string;
}): ExperimentRunWithItems => {
  const targetIds = Array.from({ length: targetCount }, (_, index) => `target-${index + 1}`);
  const rows = [0, 1].flatMap((index) => targetIds.map((targetId) => ({ index, targetId })));
  return {
    experimentId: "experiment-1",
    runId,
    projectId: "project-1",
    completeness: WHOLE_RUN_COMPLETENESS,
    targets: targetIds.map((id) => ({ id, name: id, type: "prompt" })),
    dataset: rows.map(({ index, targetId }) => ({
      index,
      targetId,
      entry: { input: `question ${index}` },
      predicted: { output: `answer ${index}` },
      cost: 0.001 * (index + 1),
      duration: 400 * (index + 1),
    })),
    evaluations: rows.map(({ index, targetId }) => ({
      evaluator: "judge",
      name: "Judge",
      targetId,
      status: "processed",
      index,
      score: index === 0 ? 0.4 : 0.8,
    })),
    timestamps: { createdAt: 1, updatedAt: 1, finishedAt: 2 },
  } as ExperimentRunWithItems;
};

/** The runs list and the shown run; any other read is one the page should not make. */
const answerFor =
  ({ targetCount, runIds }: { targetCount: number; runIds: string[] }): UiProcedureAnswer =>
  async ({ path, input }) => {
    if (path === "experiments.getExperimentBatchEvaluationRuns") {
      return {
        runs: runIds.map((runId) => ({
          runId,
          timestamps: { createdAt: 1, updatedAt: 1, finishedAt: 2 },
          targets: [],
          summary: { evaluations: {} },
        })),
      };
    }
    if (path === "experiments.getExperimentBatchEvaluationRun") {
      const runId = (input as { runId?: string } | undefined)?.runId ?? "run-1";
      return runWith({ targetCount, runId });
    }
    throw new Error(`No test answer for ${path}`);
  };

const project = { id: "project-1", slug: "acme", name: "Project" } as UiHostProject;

const renderPage = (targetCount: number, runIds: string[] = ["run-1"]) => {
  const transport = answeringUiTransport(answerFor({ targetCount, runIds }));
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  return renderWithDesignSystem(
    <experimentApi.Provider client={transport} queryClient={queryClient}>
      <datasetClient.Provider client={transport} queryClient={queryClient}>
        <BatchEvaluationResults
          project={project}
          experiment={
            {
              id: "experiment-1",
              slug: "support-eval",
              name: "Support",
              type: "BATCH_EVALUATION_V2",
            } as ExperimentRow
          }
        />
      </datasetClient.Provider>
    </experimentApi.Provider>,
  );
};

/** jsdom has no scrollIntoView; each test gets its own stub, and the prototype is put back after. */
const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
let scrollIntoView = vi.fn();
beforeEach(() => {
  scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: scrollIntoView,
    configurable: true,
    writable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalScrollIntoView) {
    Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

/** jsdom lays nothing out; the virtualised table draws rows only into a viewport with a size. */
const giveTheTableAViewport = () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1200);
};

const dotOfRow = ({ strip, rowIndex }: { strip: HTMLElement; rowIndex: number }) => {
  const dot = within(strip)
    .getAllByTestId("metric-dot")
    .find((element) => element.getAttribute("data-row-index") === String(rowIndex));
  if (!dot) throw new Error(`No dot for row ${rowIndex}`);
  return dot;
};

describe("given a run's results page", () => {
  /** @scenario "The results page shows the strip for one target and hides it with the Charts button" */
  it("shows the metrics strip for one target, and the Charts button hides it", async () => {
    renderPage(1);

    expect(await screen.findByTestId("single-run-metrics")).toBeInTheDocument();
    expect(screen.getByTestId("single-run-metric-judge")).toBeInTheDocument();
    expect(screen.queryByTestId("chart-cost")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("toggle-charts-button"));
    expect(screen.queryByTestId("single-run-metrics")).not.toBeInTheDocument();
  });

  /** @scenario "Clicking a dot takes the reader to the row in the table and highlights it" */
  it("scrolls the table to a clicked dot's row and highlights it for a moment", async () => {
    giveTheTableAViewport();
    renderPage(1);

    const judge = await screen.findByTestId("single-run-metric-judge");
    fireEvent.click(dotOfRow({ strip: judge, rowIndex: 1 }));

    const row = await waitFor(() => {
      const found = document.querySelector('tr[data-row-index="1"]');
      expect(found).toHaveAttribute("data-highlighted", "true");
      return found;
    });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts).toContain(row);
    expect(document.querySelector('tr[data-row-index="0"]')).not.toHaveAttribute(
      "data-highlighted",
    );
    await waitFor(() => expect(row).not.toHaveAttribute("data-highlighted"), { timeout: 3000 });
  });

  /** @scenario "The dots can be reached and opened with the keyboard" */
  it("goes to the row when a focused dot gets Enter", async () => {
    giveTheTableAViewport();
    renderPage(1);

    const judge = await screen.findByTestId("single-run-metric-judge");
    const dot = dotOfRow({ strip: judge, rowIndex: 0 });
    const otherDot = dotOfRow({ strip: judge, rowIndex: 1 });
    expect(dot).toHaveAttribute("tabindex", "0");
    expect(otherDot).toHaveAttribute("tabindex", "-1");
    expect(dot).toHaveAccessibleName("Row 1: 0.4, show in the table");
    dot.focus();
    fireEvent.keyDown(dot, { key: "ArrowRight" });
    expect(otherDot).toHaveFocus();
    expect(otherDot).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(otherDot, { key: "ArrowLeft" });
    expect(dot).toHaveFocus();
    fireEvent.keyDown(dot, { key: "Enter" });

    await waitFor(() =>
      expect(document.querySelector('tr[data-row-index="0"]')).toHaveAttribute(
        "data-highlighted",
        "true",
      ),
    );
  });

  /** @scenario "A dot whose row the filters hide clears the filters first" */
  it("clears a filter hiding the clicked dot's row and keeps the sort", async () => {
    const user = userEvent.setup();
    giveTheTableAViewport();
    renderPage(1);

    const judge = await screen.findByTestId("single-run-metric-judge");
    await user.click(screen.getByTestId("column-sort-dataset:input"));
    const sortState = screen.getByTestId("column-sort-dataset:input").getAttribute("data-sorted");
    expect(sortState).toBe("asc");
    await user.click(screen.getByRole("button", { name: "Filter input" }));
    await user.type(await screen.findByLabelText("input contains"), "question 0");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(screen.getByTestId("result-row-count")).toHaveTextContent("1 of 2 rows"),
    );
    expect(document.querySelector('tr[data-row-index="1"]')).toBeNull();

    fireEvent.click(dotOfRow({ strip: judge, rowIndex: 1 }));

    await waitFor(() =>
      expect(document.querySelector('tr[data-row-index="1"]')).toHaveAttribute(
        "data-highlighted",
        "true",
      ),
    );
    expect(screen.getByTestId("result-row-count")).toHaveTextContent("2 rows");
    expect(screen.getByTestId("column-sort-dataset:input").getAttribute("data-sorted")).toBe(
      sortState,
    );
  });

  /** @scenario "A clicked dot takes the reader to its row once" */
  it("does not scroll to the row again when the table comes back after a comparison", async () => {
    giveTheTableAViewport();
    renderPage(1, ["run-1", "run-2"]);

    const judge = await screen.findByTestId("single-run-metric-judge");
    fireEvent.click(dotOfRow({ strip: judge, rowIndex: 1 }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.querySelector('tr[data-highlighted="true"]')).toBeNull(), {
      timeout: 3000,
    });

    fireEvent.click(screen.getByTestId("compare-button"));
    await waitFor(() => expect(screen.queryByTestId("single-run-metrics")).toBeNull());
    fireEvent.click(await screen.findByTestId("exit-compare-button"));
    await screen.findByTestId("single-run-metric-judge");
    await waitFor(() => expect(document.querySelector('tr[data-row-index="1"]')).not.toBeNull());

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(document.querySelector('tr[data-highlighted="true"]')).toBeNull();
  });

  /** @scenario "A run with several targets keeps its bar charts and shows no strip" */
  it("keeps the bar charts and shows no strip for two targets", async () => {
    renderPage(2);

    expect(await screen.findByTestId("chart-cost")).toBeInTheDocument();
    expect(screen.getByTestId("chart-latency")).toBeInTheDocument();
    expect(screen.queryByTestId("single-run-metrics")).not.toBeInTheDocument();
  });
});
