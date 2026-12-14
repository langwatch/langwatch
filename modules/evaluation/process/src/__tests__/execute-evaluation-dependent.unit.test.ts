/**
 * @vitest-environment node
 * An online evaluation that reads another evaluation's result: not queued when the trace settles,
 * and judged with the upstream result as variables when the micro-batch matches it. ADR-249.
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import { describe, expect, it } from "vitest";

import { DEPENDENT_SKIP } from "../rules/evaluation-dependent.rules.ts";
import { buildExecuteCommand } from "./support/evaluation-execution.fixtures.ts";
import {
  LABELLED_REFUND,
  matchHarness,
  planOf,
  prepare,
  queryMonitor,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";

const dependentMonitor = () => queryMonitor({ plan: planOf([LABELLED_REFUND]) });

const dependency = (overrides: Record<string, unknown> = {}) => ({
  evaluatorId: "monitor-a",
  evaluationId: "evaluation-upstream",
  label: "unresolved",
  passed: null,
  score: null,
  details: "The customer asked twice",
  ...overrides,
});

describe("an online evaluation that reads another evaluation's result", () => {
  /** @scenario "A settled trace is not queued for an evaluation that waits for another result" */
  it("queues nothing when the trace settles and drops the run", async () => {
    const harness = matchHarness({ microbatchFlag: true });

    const { deps } = await prepare({ monitor: dependentMonitor(), harness, attempt: 1 });

    expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    const decision = await harness.queryMatch.decide({
      data: buildExecuteCommand({}).data,
      monitor: dependentMonitor(),
    });
    expect(decision).toEqual({ kind: "unmatched", reason: DEPENDENT_SKIP.awaitsUpstream });
  });

  describe("when the micro-batch matches the queued trace", () => {
    /** @scenario "The matched dependent run reads the upstream result as variables" */
    it("judges it reading upstream_result and upstream_details", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps } = await prepare({
        monitor: dependentMonitor(),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: {} }, dependency: dependency() },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            upstream_result: "unresolved",
            upstream_details: "The customer asked twice",
          },
        }),
      );
    });

    /** @scenario "A dependent query that selects no variables still hands the judge the upstream result" */
    it("keeps the mappings and adds upstream_result beside them", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps } = await prepare({
        monitor: dependentMonitor(),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: null }, dependency: dependency() },
      });

      const [command] = deps.evaluations.executeForTrace.mock.calls[0] ?? [];
      expect(command).toMatchObject({
        upstream: { upstream_result: "unresolved", upstream_details: "The customer asked twice" },
      });
      expect(command).not.toHaveProperty("variables");
    });

    /** @scenario "A variable the query selects under the same name wins over the upstream result" */
    it("keeps the query's own upstream_result", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps } = await prepare({
        monitor: dependentMonitor(),
        harness,
        attempt: 1,
        overrides: {
          microbatch: { variables: { upstream_result: "from the query" } },
          dependency: dependency(),
        },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: expect.objectContaining({ upstream_result: "from the query" }),
        }),
      );
    });

    /** @scenario "An upstream verdict with no label reads as passed or failed" */
    it("reads a failed verdict with no label as failed", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps } = await prepare({
        monitor: dependentMonitor(),
        harness,
        attempt: 1,
        overrides: {
          microbatch: { variables: {} },
          dependency: dependency({ label: null, passed: false, details: null }),
        },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: { upstream_result: "failed", upstream_details: "" },
        }),
      );
    });
  });
});
