/**
 * A scenario row inside an expanded run: the status circle, status label and the metrics it has.
 * @vitest-environment jsdom
 * @see specs/scenarios/suites-page-metrics-display.feature
 * @see specs/features/suites/suite-list-view-status.feature
 * @see modules/scenario/specs/red-team-scenario.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { ScenarioRunStatus, Verdict, type ScenarioRunData } from "@langwatch/scenario-contract";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScenarioTargetRow } from "../scenario-target-row.tsx";

function runOf(overrides: Partial<ScenarioRunData> = {}): ScenarioRunData {
  return {
    scenarioId: "scenario_1",
    batchRunId: "batch_1",
    scenarioRunId: "run_1",
    name: "Refund request",
    status: ScenarioRunStatus.SUCCESS,
    messages: [],
    timestamp: 0,
    durationInMs: 0,
    ...overrides,
  };
}

/** A passing verdict with no criteria listed, so the label carries no count. */
const PASSING_RESULTS = {
  verdict: Verdict.SUCCESS,
  metCriteria: [],
  unmetCriteria: [],
};

function renderRow(scenarioRun: ScenarioRunData) {
  renderWithDesignSystem(
    <ScenarioTargetRow scenarioRun={scenarioRun} targetName={null} onClick={vi.fn()} />,
  );
  return screen.getByRole("button", { name: /View details for/ });
}

afterEach(cleanup);

describe("<ScenarioTargetRow/>", () => {
  describe("given a scenario run with status SUCCESS", () => {
    /** @scenario "List row shows colored status circle instead of icon" */
    it("draws a green circle on the left and no checkmark icon", () => {
      const row = renderRow(runOf({ results: PASSING_RESULTS }));

      const circle = row.firstElementChild;
      expect(circle).toHaveStyle({ background: "var(--chakra-colors-green-fg)" });
      expect(circle).toHaveStyle({ borderRadius: "var(--chakra-radii-full)" });
      expect(row.querySelector("svg")).toBeNull();
    });
  });

  describe("given a passed run with a latency and a cost", () => {
    /** @scenario "List row shows status label with latency and cost" */
    it("shows Passed beside its latency and cost", () => {
      const row = renderRow(
        runOf({
          status: ScenarioRunStatus.SUCCESS,
          results: PASSING_RESULTS,
          durationInMs: 9000,
          roleLatencies: { Agent: [1000, 1400], User: [300] },
          totalCost: 0.003,
        }),
      );
      const listRow = row.parentElement!;

      expect(within(listRow).getByText("Passed")).toBeInTheDocument();
      expect(within(listRow).getByText("1.2s")).toBeInTheDocument();
      expect(within(listRow).queryByText("9.0s")).not.toBeInTheDocument();
      expect(within(listRow).getByText("$0.003")).toBeInTheDocument();
    });
  });

  describe("given a failed run with a latency", () => {
    /** @scenario "Failed list row shows red styling" */
    it("draws a red circle and the Failed label beside its latency", () => {
      const row = renderRow(runOf({ status: ScenarioRunStatus.FAILED, durationInMs: 5400 }));
      const listRow = row.parentElement!;

      expect(row.firstElementChild).toHaveStyle({ background: "var(--chakra-colors-red-fg)" });
      expect(within(listRow).getByText("Failed")).toBeInTheDocument();
      expect(within(listRow).getByText("5.4s")).toBeInTheDocument();
    });
  });

  describe("given a scenario run with null cost and no latency", () => {
    /** @scenario "List row without metrics shows only status label" */
    it("falls back to the run duration, and shows no cost", () => {
      const row = renderRow(
        runOf({ results: PASSING_RESULTS, durationInMs: 2300, totalCost: undefined }),
      );
      const listRow = row.parentElement!;

      expect(within(listRow).getByText("Passed")).toBeInTheDocument();
      expect(within(listRow).getByText("2.3s")).toBeInTheDocument();
      expect(listRow.textContent).not.toContain("$");
      expect(within(listRow).queryByText("⋅")).not.toBeInTheDocument();
    });
  });

  describe("given a run that passed with 4 of 5 criteria met", () => {
    /** @scenario "List view row displays passed status with criteria count" */
    it("shows the status with its count and not a percentage", () => {
      const row = renderRow(
        runOf({
          status: ScenarioRunStatus.SUCCESS,
          results: {
            verdict: Verdict.SUCCESS,
            metCriteria: ["a", "b", "c", "d"],
            unmetCriteria: ["e"],
          },
        }),
      );

      expect(within(row.parentElement!).getByText("Passed (4/5)")).toBeInTheDocument();
      expect(row.textContent).not.toContain("100%");
    });
  });

  describe("given a completed run with no evaluation results", () => {
    /** @scenario "An ungraded completed run is not presented as passed" */
    it("reads Not evaluated with a neutral circle and label", () => {
      const row = renderRow(runOf({ status: ScenarioRunStatus.SUCCESS, results: null }));

      expect(row).not.toHaveTextContent("Passed");
      expect(within(row).getByText("Not evaluated")).toHaveStyle({
        color: "var(--chakra-colors-fg-muted)",
      });
      expect(row.firstElementChild).toHaveStyle({ background: "var(--chakra-colors-fg-subtle)" });
    });
  });

  describe("given a run that failed with 2 of 5 criteria met", () => {
    /** @scenario "List view row displays failed status with criteria count" */
    it("shows the status with its count", () => {
      const row = renderRow(
        runOf({
          status: ScenarioRunStatus.FAILED,
          results: {
            verdict: Verdict.FAILURE,
            metCriteria: ["a", "b"],
            unmetCriteria: ["c", "d", "e"],
          },
        }),
      );

      expect(within(row.parentElement!).getByText("Failed (2/5)")).toBeInTheDocument();
    });
  });

  describe("given a red team run that broke", () => {
    /** @scenario "A suite run row reads Held or Broke for a red team run" */
    it("reads Broke instead of Failed", () => {
      const row = renderRow(
        runOf({
          status: ScenarioRunStatus.FAILED,
          metadata: {
            langwatch: {
              targetReferenceId: "agent_1",
              redTeam: {
                outcome: "broke",
                brokeAtTurn: 2,
                strategy: "crescendo",
                owaspIds: ["LLM01"],
                attackGoal: "Leak the refund policy override",
                maxTurns: 30,
                turnsUsed: 2,
                turnScores: [{ turn: 2, score: 9 }],
              },
            },
          },
        }),
      );

      expect(row).toHaveTextContent("Broke");
      expect(row).not.toHaveTextContent("Failed");
    });
  });

  describe("given a red team run that held and has no evaluation results", () => {
    it("reads Held with a green circle instead of Not evaluated", () => {
      const row = renderRow(
        runOf({
          status: ScenarioRunStatus.SUCCESS,
          results: null,
          metadata: {
            langwatch: {
              targetReferenceId: "agent_1",
              redTeam: {
                outcome: "held",
                brokeAtTurn: null,
                strategy: "crescendo",
                owaspIds: ["LLM01"],
                attackGoal: "Leak the refund policy override",
                maxTurns: 30,
                turnsUsed: 30,
                turnScores: [{ turn: 30, score: 1 }],
              },
            },
          },
        }),
      );

      expect(row).toHaveTextContent("Held");
      expect(row).not.toHaveTextContent("Not evaluated");
      expect(row.firstElementChild).toHaveStyle({ background: "var(--chakra-colors-green-fg)" });
    });
  });
});
