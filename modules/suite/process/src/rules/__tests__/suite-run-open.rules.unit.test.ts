/**
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import type { SuiteRunHeldBackRun } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import { heldBackRunsOfSet } from "../suite-run-open.rules.ts";

const PLAN_SET = "__internal__suite_1__suite";

function heldBack(scenarioRunId: string, batchRunId = "batch_1"): SuiteRunHeldBackRun {
  return {
    batchRunId,
    scenarioRunId,
    scenarioId: "scenario_1",
    targetType: "http",
    targetReferenceId: "agent_1",
  };
}

describe("heldBackRunsOfSet()", () => {
  /** @scenario "A capped suite run lists the runs it has not queued yet" */
  it("answers the held-back runs of the set's open suite runs only", () => {
    const runs = heldBackRunsOfSet({
      scenarioSetId: PLAN_SET,
      runs: [
        { Status: "IN_PROGRESS", ScenarioSetId: PLAN_SET, HeldBackRuns: [heldBack("run_2")] },
        { Status: "PENDING", ScenarioSetId: PLAN_SET, HeldBackRuns: [heldBack("run_9", "b_2")] },
        { Status: "IN_PROGRESS", ScenarioSetId: "other_set", HeldBackRuns: [heldBack("run_x")] },
        { Status: "SUCCESS", ScenarioSetId: PLAN_SET, HeldBackRuns: [heldBack("run_old")] },
        { Status: "IN_PROGRESS", ScenarioSetId: PLAN_SET },
      ],
    });

    expect(runs.map((run: SuiteRunHeldBackRun) => run.scenarioRunId)).toEqual(["run_2", "run_9"]);
  });
});
