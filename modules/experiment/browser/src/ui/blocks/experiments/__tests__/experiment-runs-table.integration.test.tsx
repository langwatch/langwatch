/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { ListMetric } from "../../../../model/experiments/experiment-list-metrics.ts";
import { ExperimentRunsTable } from "../experiment-runs-table.tsx";

afterEach(cleanup);

const metric: ListMetric = { key: "c", evaluatorId: "c", label: "correct", kind: "passRate" };

const run = (n: number, evaluations: ExperimentRun["summary"]["evaluations"]): ExperimentRun => ({
  experimentId: "e",
  runId: `r${n}`,
  workflowVersion: null,
  timestamps: { createdAt: n * 1000, updatedAt: n * 1000, finishedAt: n * 1000 + 1 },
  summary: { evaluations },
});

describe("given a run that has the score and an earlier run that has none", () => {
  /** @scenario A run that lacks an earlier score says so */
  it("says there is no earlier score, not that the run has no score", () => {
    renderWithDesignSystem(
      <ExperimentRunsTable
        runs={[
          run(1, {}),
          run(2, { c: { name: "correct", averageScore: 0.8, averagePassed: 0.8 } }),
        ]}
        metric={metric}
        resultsHref="/p/experiments/e"
      />,
    );
    expect(screen.getByText("no earlier correct score")).toBeTruthy();
    expect(screen.getByText("first run")).toBeTruthy();
  });
});
