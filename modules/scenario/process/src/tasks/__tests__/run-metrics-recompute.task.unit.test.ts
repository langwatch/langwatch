/**
 * @vitest-environment node
 * The operator's task over the real recompute service, memory run store, compute handler and
 * run fold: parses the targets, dry-runs unless --apply, fails when a read or send failed.
 * @see modules/scenario/specs/run-metrics-recompute-task.feature
 */
import { describe, expect, it } from "vitest";

import {
  TENANT,
  type TraceSummaries,
  finishedRun,
  runMetricsRecomputeWorld,
} from "../../__tests__/support/run-metrics-recompute.fixture.ts";
import type { SimulationRunStateData } from "../../eventing/simulation-run-state.projection.ts";
import { RunMetricsRecomputeTask } from "../run-metrics-recompute.task.ts";

async function harness(world: {
  runs: SimulationRunStateData[];
  summaries?: TraceSummaries;
  unreadable?: string[];
  queueDownFor?: string[];
}) {
  const { service, runOf, summaryReads } = await runMetricsRecomputeWorld(world);
  const task = RunMetricsRecomputeTask.create({ recompute: service });
  const run = (...args: string[]) => task.run({ args, signal: new AbortController().signal });
  const metricsOn = async (scenarioRunId: string) =>
    Object.keys((await runOf(scenarioRunId)).TraceMetrics).toSorted();
  return { task, run, metricsOn, summaryReads };
}

describe("the scenario-run-metrics-recompute task", () => {
  describe("given targets without --apply", () => {
    /** @scenario "A dry run reports what would be sent and sends nothing" */
    it("records nothing on any run it names", async () => {
      const { run, metricsOn } = await harness({
        runs: [finishedRun(), finishedRun({ ScenarioRunId: "run-2", TraceIds: ["trace-2"] })],
        summaries: { "trace-1": { totalCost: 0.003 }, "trace-2": { totalCost: 0.002 } },
      });

      await run(`${TENANT}:run-1:trace-1`, `${TENANT}:run-2`);

      expect(await metricsOn("run-1")).toEqual([]);
      expect(await metricsOn("run-2")).toEqual([]);
    });
  });

  describe("given targets with --apply", () => {
    /** @scenario "Applying sends the pull command at the run's finish time for each trace still missing metrics" */
    it("records the metrics, keeping a trace id that holds a colon whole", async () => {
      const { run, metricsOn } = await harness({
        runs: [finishedRun({ TraceIds: ["trace:with:colons", "trace-2"] })],
        summaries: { "trace:with:colons": { totalCost: 0.003 }, "trace-2": { totalCost: 0.002 } },
      });

      await run("--apply", `${TENANT}:run-1:trace:with:colons`);

      expect(await metricsOn("run-1")).toEqual(["trace:with:colons"]);
    });
  });

  describe("when a read and a send failed", () => {
    /** @scenario "A failed read or send is reported, the rest still go, and the task fails naming how many" */
    it("still records the trace that went through and fails naming how many failed", async () => {
      const { run, metricsOn } = await harness({
        runs: [finishedRun({ TraceIds: ["trace-1", "trace-2", "trace-3"] })],
        summaries: {
          "trace-1": { totalCost: 0.003 },
          "trace-2": { totalCost: 0.002 },
          "trace-3": { totalCost: 0.001 },
        },
        unreadable: ["trace-1"],
        queueDownFor: ["trace-2"],
      });

      await expect(run("--apply", `${TENANT}:run-1`)).rejects.toThrow(
        "2 of 3 targets failed to read or send",
      );
      expect(await metricsOn("run-1")).toEqual(["trace-3"]);
    });
  });

  describe("given a malformed target", () => {
    /** @scenario "A malformed target is refused with the usage and nothing is read" */
    it.each([
      ["no target", []],
      ["only --apply", ["--apply"]],
      ["a target without a run id", [TENANT]],
      ["a target with an empty run id", [`${TENANT}:`]],
      ["a target with an empty trace id", [`${TENANT}:run-1:`]],
    ])("refuses %s with the usage and reads nothing", async (_what, args) => {
      const { run, metricsOn, summaryReads } = await harness({
        runs: [finishedRun()],
        summaries: { "trace-1": { totalCost: 0.003 } },
      });

      await expect(run(...args)).rejects.toThrow("scenario-run-metrics-recompute [--apply]");
      expect(summaryReads).toEqual([]);
      expect(await metricsOn("run-1")).toEqual([]);
    });
  });

  it("is named for the tasks runner", async () => {
    const { task } = await harness({ runs: [] });

    expect(task.name).toBe("scenario-run-metrics-recompute");
  });
});
