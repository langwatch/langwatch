// @vitest-environment jsdom
/**
 * How often the results page reads its runs again while one of them is live.
 * Spec: modules/experiment/specs/experiment-results-large-runs.feature
 */

import { readHintGapOf } from "@langwatch/browser-host/cache-tiers";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BatchEvaluationResults } from "../batch-evaluation-results.tsx";

const RUN_IDS = ["run-1", "run-2", "run-3"];
const { runReads } = vi.hoisted(() => ({
  runReads: [] as { runId: string; meta?: Record<string, unknown> }[],
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("../../../../behavior/result-feedback-scope.tsx", () => ({
  ResultFeedbackScope: ({ children }: { children: unknown }) => children,
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { compare: "run-1,run-2,run-3", runId: "run-2" }, pathname: "/" }),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-run-dataset-versions.ts", () => ({
  useRunDatasetVersions: () => ({}),
}));
vi.mock("../../../../behavior/batch-evaluation-results/use-show-comparison-leaderboard.ts", () => ({
  useShowComparisonLeaderboard: () => false,
}));
vi.mock("../batch-evaluation-results-header.tsx", () => ({
  BatchEvaluationResultsHeader: () => null,
}));
vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    experiments: {
      getExperimentBatchEvaluationRuns: {
        useQuery: () => ({
          isLoading: false,
          data: {
            runs: RUN_IDS.map((runId, index) => ({
              runId,
              timestamps: { createdAt: index, updatedAt: index, finishedAt: null },
              targets: [],
              summary: { evaluations: {} },
            })),
          },
        }),
      },
      getExperimentBatchEvaluationRun: {
        useQuery: (
          { runId }: { runId: string },
          options: { enabled: boolean; meta?: Record<string, unknown> },
        ) => {
          if (options.enabled) runReads.push({ runId, meta: options.meta });
          return { data: undefined, isLoading: true, error: null };
        },
      },
    },
  },
}));

afterEach(() => {
  cleanup();
  runReads.length = 0;
});

describe("given a results page comparing three runs", () => {
  describe("when it reads the run shown and the runs compared", () => {
    /** @scenario "A live run's results are read again at most every three seconds" */
    it("asks for three seconds between the refetches of each", () => {
      renderWithDesignSystem(
        <BatchEvaluationResults
          project={{ id: "project-1", slug: "project-1", name: "Project" } as never}
          experiment={{ id: "experiment-1", slug: "experiment-1", name: "Experiment" } as never}
        />,
      );

      const readsOf = (id: string) => runReads.filter(({ runId }) => runId === id).length;
      expect(new Set(runReads.map(({ runId }) => runId))).toEqual(new Set(RUN_IDS));
      // run-2 is the run shown and one of the compared, so it is read on both paths.
      expect(readsOf("run-2")).toBeGreaterThan(readsOf("run-1"));
      expect(runReads.filter(({ meta }) => readHintGapOf(meta) !== 3_000)).toEqual([]);
    });
  });
});
