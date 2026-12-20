// @vitest-environment jsdom
/**
 * When the results page shows the single-run metrics strip, and when it keeps its bar charts.
 * Spec: modules/experiment/specs/experiment-single-run-metrics.feature
 */
import "@testing-library/jest-dom/vitest";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WHOLE_RUN_COMPLETENESS } from "../../../../__tests__/run-completeness.fixture.ts";
import { BatchEvaluationResults } from "../batch-evaluation-results.tsx";

const { shown } = vi.hoisted(() => ({ shown: { targets: 1 } }));

const runWith = (targetCount: number): ExperimentRunWithItems => {
  const targetIds = Array.from({ length: targetCount }, (_, index) => `target-${index + 1}`);
  return {
    experimentId: "experiment-1",
    runId: "run-1",
    projectId: "project-1",
    completeness: WHOLE_RUN_COMPLETENESS,
    targets: targetIds.map((id) => ({ id, name: id, type: "prompt" })),
    dataset: [0, 1].flatMap((index) =>
      targetIds.map((targetId) => ({
        index,
        targetId,
        entry: { input: `question ${index}` },
        predicted: { output: `answer ${index}` },
        cost: 0.001 * (index + 1),
        duration: 400 * (index + 1),
      })),
    ),
    evaluations: [0, 1].flatMap((index) =>
      targetIds.map((targetId) => ({
        evaluator: "judge",
        name: "Judge",
        targetId,
        status: "processed",
        index,
        score: index === 0 ? 0.4 : 0.8,
      })),
    ),
    timestamps: { createdAt: 1, updatedAt: 1, finishedAt: 2 },
  } as ExperimentRunWithItems;
};

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));
vi.mock("../../../../behavior/result-feedback-scope.tsx", () => ({
  ResultFeedbackScope: ({ children }: { children: unknown }) => children,
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { runId: "run-1" }, pathname: "/" }),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-run-dataset-versions.ts", () => ({
  useRunDatasetVersions: () => ({}),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-show-comparison-leaderboard.ts", () => ({
  useShowComparisonLeaderboard: () => false,
}));
vi.mock("../../batch-results/results-export-menu.tsx", () => ({
  ResultsExportMenu: () => null,
}));
vi.mock("../../batch-results/comparison-charts.tsx", () => ({
  ComparisonCharts: ({ isVisible }: { isVisible: boolean }) =>
    isVisible ? <div data-testid="comparison-charts" /> : null,
}));
vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    experiments: {
      getExperimentBatchEvaluationRuns: {
        useQuery: () => ({
          isLoading: false,
          data: {
            runs: [
              {
                runId: "run-1",
                timestamps: { createdAt: 1, updatedAt: 1, finishedAt: 2 },
                targets: [],
                summary: { evaluations: {} },
              },
            ],
          },
        }),
      },
      getExperimentBatchEvaluationRun: {
        useQuery: () => ({ data: runWith(shown.targets), isLoading: false, error: null }),
      },
    },
  },
}));

const renderPage = () =>
  renderWithDesignSystem(
    <BatchEvaluationResults
      project={{ id: "project-1", slug: "project-1", name: "Project" } as never}
      experiment={{ id: "experiment-1", slug: "experiment-1", name: "Experiment" } as never}
    />,
  );

afterEach(cleanup);

describe("given a run's results page", () => {
  /** @scenario "The results page shows the strip for one target and hides it with the Charts button" */
  it("shows the metrics strip for one target, and the Charts button hides it", () => {
    shown.targets = 1;
    renderPage();

    expect(screen.getByTestId("single-run-metrics")).toBeInTheDocument();
    expect(screen.getByTestId("single-run-metric-judge")).toBeInTheDocument();
    expect(screen.queryByTestId("comparison-charts")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("toggle-charts-button"));
    expect(screen.queryByTestId("single-run-metrics")).not.toBeInTheDocument();
  });

  /** @scenario "A run with several targets keeps its bar charts and shows no strip" */
  it("keeps the bar charts and shows no strip for two targets", () => {
    shown.targets = 2;
    renderPage();

    expect(screen.getByTestId("comparison-charts")).toBeInTheDocument();
    expect(screen.queryByTestId("single-run-metrics")).not.toBeInTheDocument();
  });
});
