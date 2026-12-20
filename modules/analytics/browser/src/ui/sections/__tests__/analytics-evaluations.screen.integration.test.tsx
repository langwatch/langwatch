/**
 * @vitest-environment jsdom
 * The Evaluators tab draws a card for every evaluator with results, monitor or not, and a
 * monitor's cards ask only for its online evaluation's own results. The evaluator options come
 * from the analytics transport, answered from the test.
 * @see modules/analytics/specs/evaluation-charts-match-results.feature
 */

import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { CustomGraphInput } from "@langwatch/dashboard-contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import type * as UseDashboards from "../../../behavior/use-dashboards.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../testing.tsx";

type Option = { field: string; label: string; count: number };

const state: {
  monitors: { id: string; name: string; checkType: string; enabled: boolean }[];
  options: Record<string, Option[]>;
} = { monitors: [], options: {} };

vi.mock("../../../behavior/use-dashboards.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof UseDashboards>()),
  useProjectMonitors: () => ({ data: state.monitors }),
}));
vi.mock("../custom-graph.tsx", () => ({
  CustomGraph: ({ input }: { input: CustomGraphInput }) => (
    <div data-testid="graph" data-graph={JSON.stringify(input)} />
  ),
}));

import AnalyticsEvaluationsScreen from "../analytics/analytics-evaluations.screen.tsx";

/** Answers each filter field's options from the test state; every other read is empty. */
function answer(call: UiProcedureCall): Promise<unknown> {
  if (call.path === "analytics.dataForFilter") {
    const { field } = call.input as { field: string };
    return Promise.resolve({ options: state.options[field] ?? [] });
  }
  if (call.path === "topics.getTopicCounts") {
    return Promise.resolve({ topicCounts: [], subtopicCounts: [] });
  }
  return Promise.reject(new Error(`No test answer for ${call.path}`));
}

function renderScreen() {
  const host = new StubAnalyticsHost({ project });
  render(
    <AnalyticsTestHarness host={host}>
      <analyticsApi.Provider
        client={answeringUiTransport(answer)}
        queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
      >
        <AnalyticsEvaluationsScreen />
      </analyticsApi.Provider>
    </AnalyticsTestHarness>,
  );
}

afterEach(cleanup);

const project = {
  id: "proj-1",
  slug: "proj-1",
  name: "Project",
  hasFirstMessage: true,
  kind: "standard",
};

const SDK_EVALUATOR: Option = {
  field: "customeval_toxicity_boolean",
  label: "[custom] Toxicity",
  count: 4,
};

const graphs = (): CustomGraphInput[] =>
  screen
    .queryAllByTestId("graph")
    .map((node) => JSON.parse(node.getAttribute("data-graph") ?? "{}") as CustomGraphInput);

const graphsOf = (evaluatorId: string) =>
  graphs().filter((graph) => graph.graphId.endsWith(`_${evaluatorId}`));

beforeEach(() => {
  state.monitors = [];
  state.options = {};
});

describe("the Evaluators tab", () => {
  describe("given a monitor and an SDK evaluator that is no monitor", () => {
    /** @scenario "The Evaluators tab shows a card for every evaluator with results" */
    it("draws a card for each, and only the monitor's ask for online results", async () => {
      state.monitors = [
        { id: "monitor_1", name: "Faithfulness", checkType: "ragas/faithfulness", enabled: true },
      ];
      state.options = {
        "evaluations.evaluator_id": [
          { field: "monitor_1", label: "[ragas/faithfulness] Faithfulness", count: 3 },
          SDK_EVALUATOR,
        ],
        "evaluations.evaluator_id.has_passed": [SDK_EVALUATOR],
      };

      renderScreen();

      await waitFor(() => expect(graphsOf(SDK_EVALUATOR.field)).toHaveLength(3));
      expect(screen.getByText("Overall Health")).toBeInTheDocument();
      expect(screen.getAllByText("Faithfulness").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Toxicity").length).toBeGreaterThan(0);
      const monitorGraphs = graphsOf("monitor_1");
      const sdkGraphs = graphsOf(SDK_EVALUATOR.field);
      expect(monitorGraphs.length).toBeGreaterThan(0);
      expect(monitorGraphs.every((graph) => graph.onlineResultsOnly === true)).toBe(true);
      expect(sdkGraphs.map((graph) => graph.graphId)).toEqual([
        `evalSummary_${SDK_EVALUATOR.field}`,
        `evalTimeline_${SDK_EVALUATOR.field}`,
        `evalPassRate_${SDK_EVALUATOR.field}`,
      ]);
      expect(sdkGraphs.some((graph) => graph.onlineResultsOnly)).toBe(false);
    });
  });

  describe("given SDK evaluation results and no monitors", () => {
    /** @scenario "The Evaluators tab shows the overall cards for a project with results but no monitors" */
    it("shows the overall cards and the SDK evaluator's card, not the empty banner", async () => {
      state.options = {
        "evaluations.evaluator_id": [SDK_EVALUATOR],
        "evaluations.evaluator_id.has_score": [SDK_EVALUATOR],
      };

      renderScreen();

      await waitFor(() => expect(graphsOf(SDK_EVALUATOR.field)).toHaveLength(2));
      expect(screen.getByText("Overall Health")).toBeInTheDocument();
      expect(screen.getAllByText("Toxicity").length).toBeGreaterThan(0);
      expect(graphsOf(SDK_EVALUATOR.field).map((graph) => graph.graphId)).toEqual([
        `evalSummary_${SDK_EVALUATOR.field}`,
        `evalTimeline_${SDK_EVALUATOR.field}`,
      ]);
      expect(screen.queryByText("No online evaluations yet")).not.toBeInTheDocument();
    });
  });
});
