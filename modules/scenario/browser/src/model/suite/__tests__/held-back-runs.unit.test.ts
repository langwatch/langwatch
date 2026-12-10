/**
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { ScenarioRunStatus, type ScenarioRunData } from "@langwatch/scenario-contract";
import type { SuiteRunHeldBackRun } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import { isHeldBackRun, isWaitingHeldBackRun, withHeldBackRuns } from "../held-back-runs.ts";

function reported(scenarioRunId: string, timestamp: number): ScenarioRunData {
  return {
    scenarioId: "scenario_1",
    batchRunId: "batch_1",
    scenarioRunId,
    name: "Refund request",
    description: null,
    metadata: null,
    status: ScenarioRunStatus.IN_PROGRESS,
    results: null,
    messages: [],
    timestamp,
    durationInMs: 0,
  };
}

function heldBack(scenarioRunId: string, batchRunId = "batch_1"): SuiteRunHeldBackRun {
  return {
    batchRunId,
    scenarioRunId,
    scenarioId: `scenario_${scenarioRunId}`,
    name: `Scenario ${scenarioRunId}`,
    targetType: "http",
    targetReferenceId: "agent_1",
  };
}

describe("withHeldBackRuns()", () => {
  describe("given held-back runs that have not reported", () => {
    /** @scenario "A waiting run's Queued row gives way to the run once it reports" */
    it("adds each as a Queued row with no time or cost, beside the runs that reported", () => {
      const merged = withHeldBackRuns({
        runs: [reported("run_1", 500)],
        heldBack: [heldBack("run_2"), heldBack("run_3")],
        now: 9_000,
      });

      expect(merged.map((run) => run.scenarioRunId)).toEqual(["run_1", "run_2", "run_3"]);
      const waiting = merged[1]!;
      expect(isWaitingHeldBackRun(waiting)).toBe(true);
      expect(waiting).toMatchObject({
        batchRunId: "batch_1",
        scenarioId: "scenario_run_2",
        name: "Scenario run_2",
        status: ScenarioRunStatus.QUEUED,
        results: null,
        durationInMs: 0,
        timestamp: 500,
      });
      expect(waiting.totalCost).toBeUndefined();
      expect(waiting.metadata?.langwatch).toMatchObject({
        targetReferenceId: "agent_1",
        targetType: "http",
      });
      expect(isHeldBackRun(merged[0]!)).toBe(false);
    });
  });

  describe("given a held-back run that already reported", () => {
    /** @scenario "A waiting run's Queued row gives way to the run once it reports" */
    it("shows the run as itself, once", () => {
      const run = reported("run_1", 500);

      const merged = withHeldBackRuns({ runs: [run], heldBack: [heldBack("run_1")], now: 9_000 });

      expect(merged).toEqual([run]);
    });
  });

  describe("given a held-back run closed before it was queued", () => {
    /** @scenario "A stopped capped suite run keeps listing the runs it never queued" */
    it("keeps its row, with the status it closed with and no longer waiting", () => {
      const merged = withHeldBackRuns({
        runs: [reported("run_1", 500)],
        heldBack: [{ ...heldBack("run_2"), closedStatus: ScenarioRunStatus.CANCELLED }],
        now: 9_000,
      });

      const closed = merged[1]!;
      expect(closed.status).toBe(ScenarioRunStatus.CANCELLED);
      expect(isHeldBackRun(closed)).toBe(true);
      expect(isWaitingHeldBackRun(closed)).toBe(false);
    });
  });

  describe("given a held-back run of a batch with no run reported yet", () => {
    /** @scenario "A waiting run's Queued row gives way to the run once it reports" */
    it("sorts it at now", () => {
      const merged = withHeldBackRuns({
        runs: [],
        heldBack: [heldBack("run_1", "b_new")],
        now: 9_000,
      });

      expect(merged[0]).toMatchObject({ batchRunId: "b_new", timestamp: 9_000 });
    });
  });
});
