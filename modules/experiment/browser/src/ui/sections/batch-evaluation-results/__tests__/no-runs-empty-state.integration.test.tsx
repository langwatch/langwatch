import "@testing-library/jest-dom/vitest";
import type { UiHostProject } from "@langwatch/browser-host/use-organization-team-project";
/**
 * An experiment that never ran says so and how to start a run, instead of waiting for results.
 * @see modules/experiment/specs/experiment-results-sort-filter-export.feature
 *
 * @vitest-environment jsdom
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureAnswer } from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  useRouter: () => ({ query: {}, pathname: "/", push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-run-dataset-versions.ts", () => ({
  useRunDatasetVersions: () => ({}),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-show-comparison-leaderboard.ts", () => ({
  useShowComparisonLeaderboard: () => false,
}));

/** The experiment's runs list answers empty; any other read is one the page should not make. */
const answer: UiProcedureAnswer = async ({ path }) => {
  if (path === "experiments.getExperimentBatchEvaluationRuns") return { runs: [] };
  throw new Error(`No test answer for ${path}`);
};

const project = { id: "project-1", slug: "acme", name: "Project" } as UiHostProject;

const renderPage = (type: ExperimentRow["type"]) =>
  renderWithDesignSystem(
    <experimentApi.Provider
      client={answeringUiTransport(answer)}
      queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
    >
      <BatchEvaluationResults
        project={project}
        experiment={
          { id: "experiment-1", slug: "support-eval", name: "Support", type } as ExperimentRow
        }
      />
    </experimentApi.Provider>,
  );

afterEach(cleanup);

describe("given an experiment with no runs", () => {
  /** @scenario "An experiment that never ran says how to start a run" */
  it("explains how to run an SDK experiment instead of waiting for results", async () => {
    renderPage("BATCH_EVALUATION_V2");
    expect(await screen.findByTestId("experiment-no-runs")).toHaveTextContent(
      "This experiment has no runs yet",
    );
    expect(screen.getByText(/LangWatch SDK/)).toBeInTheDocument();
    expect(screen.queryByText("Waiting for results...")).not.toBeInTheDocument();
  });

  /** @scenario "An experiment that never ran says how to start a run" */
  it("links a workbench experiment to the workbench to run it", async () => {
    renderPage("EVALUATIONS_V3");
    expect(await screen.findByRole("link", { name: /Open the experiment/ })).toHaveAttribute(
      "href",
      "/acme/experiments/workbench/support-eval",
    );
  });
});
