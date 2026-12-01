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
  runReads: new Map<string, { meta?: Record<string, unknown> }>(),
}));

vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({ openDrawer: vi.fn() }),
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ query: { compare: "run-1,run-2,run-3" }, pathname: "/" }),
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
          if (options.enabled) runReads.set(runId, options);
          return { data: undefined, isLoading: true, error: null };
        },
      },
    },
  },
}));

afterEach(() => {
  cleanup();
  runReads.clear();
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

      const gaps = RUN_IDS.map((runId) => [runId, readHintGapOf(runReads.get(runId)?.meta)]);
      expect(runReads.size).toBe(RUN_IDS.length);
      expect(gaps).toEqual(RUN_IDS.map((runId) => [runId, 3_000]));
    });
  });
});
