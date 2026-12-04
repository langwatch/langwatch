/**
 * @vitest-environment node
 * The operator's task: parses the targets, dry-runs unless --apply, fails when a send failed.
 * @see modules/scenario/specs/run-metrics-recompute-task.feature
 */
import { describe, expect, it } from "vitest";

import type { RunMetricsRecomputeOutcome } from "../../services/run-metrics-recompute.service.ts";
import { RunMetricsRecomputeTask } from "../run-metrics-recompute.task.ts";

type RecomputeInput = {
  targets: { tenantId: string; scenarioRunId: string; traceId?: string }[];
  apply: boolean;
};

function harness(outcomes: RunMetricsRecomputeOutcome[] = []) {
  const calls: RecomputeInput[] = [];
  const task = RunMetricsRecomputeTask.create({
    recompute: {
      recompute: async (input: RecomputeInput) => {
        calls.push(input);
        return { outcomes };
      },
    },
  });
  const run = (...args: string[]) => task.run({ args, signal: new AbortController().signal });
  return { task, run, calls };
}

describe("the scenario-run-metrics-recompute task", () => {
  describe("given targets without --apply", () => {
    /** @scenario "A dry run reports what would be sent and sends nothing" */
    it("asks for a dry run of every target", async () => {
      const { run, calls } = harness();

      await run("project-1:run-1:trace-1", "project-2:run-2");

      expect(calls).toEqual([
        {
          targets: [
            { tenantId: "project-1", scenarioRunId: "run-1", traceId: "trace-1" },
            { tenantId: "project-2", scenarioRunId: "run-2" },
          ],
          apply: false,
        },
      ]);
    });
  });

  describe("given targets with --apply", () => {
    /** @scenario "Applying sends the pull command at the run's finish time for each trace still missing metrics" */
    it("asks for the sends, keeping a trace id that holds a colon whole", async () => {
      const { run, calls } = harness();

      await run("--apply", "project-1:run-1:trace:with:colons");

      expect(calls).toEqual([
        {
          targets: [
            { tenantId: "project-1", scenarioRunId: "run-1", traceId: "trace:with:colons" },
          ],
          apply: true,
        },
      ]);
    });
  });

  describe("when a send failed", () => {
    /** @scenario "A failed send fails the task once every trace was tried" */
    it("fails naming how many sends failed", async () => {
      const { run } = harness([
        { tenantId: "p", scenarioRunId: "r", traceId: "t1", outcome: "send_failed" },
        { tenantId: "p", scenarioRunId: "r", traceId: "t2", outcome: "sent" },
      ]);

      await expect(run("--apply", "p:r")).rejects.toThrow("1 of 2 traces failed to send");
    });
  });

  describe("given a malformed target", () => {
    /** @scenario "A malformed target is refused with the usage and nothing is read" */
    it.each([
      ["no target", []],
      ["only --apply", ["--apply"]],
      ["a target without a run id", ["project-1"]],
      ["a target with an empty run id", ["project-1:"]],
      ["a target with an empty trace id", ["project-1:run-1:"]],
    ])("refuses %s with the usage and reads nothing", async (_what, args) => {
      const { run, calls } = harness();

      await expect(run(...args)).rejects.toThrow("scenario-run-metrics-recompute [--apply]");
      expect(calls).toEqual([]);
    });
  });

  it("is named for the tasks runner", () => {
    const { task } = harness();

    expect(task.name).toBe("scenario-run-metrics-recompute");
  });
});
