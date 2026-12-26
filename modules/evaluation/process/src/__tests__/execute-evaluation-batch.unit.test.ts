/**
 * @vitest-environment node
 * A batch item: one row a window's statement matched, judged with the variables it carried.
 * ADR-261.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
import { isEvaluationReportedEvent } from "@langwatch/evaluation-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvaluationRunFoldProjection } from "../eventing/evaluation-run.projection.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { BATCH_SKIP, batchCountsOfRuns } from "../rules/evaluation-batch.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import {
  matchHarness,
  planOf,
  prepare,
  REFUSING_PRECONDITIONS,
  skippedBecause,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";
const WINDOW = {
  periodStartMs: Date.parse("2026-12-17T00:00:00.000Z"),
  periodEndMs: Date.parse("2026-12-18T00:00:00.000Z"),
};
const QUESTION = { text: "CapturedInput", alias: "question", appFunction: null };
const ITEM = { batch: WINDOW, microbatch: { variables: { question: "where is my refund?" } } };

function batchMonitor(input: { level?: string } = {}) {
  return buildMonitor({
    query: "SELECT TraceId, CapturedInput AS question FROM traces WHERE ...",
    matchPlan: planOf([], [QUESTION]),
    level: input.level ?? "batch",
    schedule: { cron: "0 0 * * *", timezone: "UTC" },
    sample: 0,
    preconditions: REFUSING_PRECONDITIONS,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a batch item of an online evaluation", () => {
  /** @scenario "A batch item is judged with the variables its row selected" */
  /** @scenario "The stored preconditions still decide after the plan matches" */
  it("judges it with the carried variables, never sampled out nor queued", async () => {
    const harness = matchHarness({ withMicrobatch: true });

    const { deps } = await prepare({
      monitor: batchMonitor(),
      harness,
      attempt: 1,
      overrides: ITEM,
    });

    expect(harness.traces.findSummary).not.toHaveBeenCalled();
    expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
      expect.objectContaining({ variables: { question: "where is my refund?" } }),
    );
    expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
  });

  /** @scenario "A batch item whose evaluation moved off batch level is dropped" */
  it("drops an item whose evaluation now runs at trace level", async () => {
    const harness = matchHarness({ withMicrobatch: true });

    const { deps, events } = await prepare({
      monitor: batchMonitor({ level: "trace" }),
      harness,
      overrides: ITEM,
    });

    expect(events).toEqual(skippedBecause(BATCH_SKIP.moved));
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  /** @scenario "A batch item's run records its window" */
  it("writes the item's window end on its run, and none on a run at trace level", async () => {
    const monitor = buildMonitor({ id: "monitor-batch", projectId: PROJECT });
    const deps = buildExecutionDeps({ monitor });
    const intent = EvaluationExecutionIntentService.create({
      ...deps,
      confirmedOrganization: { allowsUnattendedSpend: async () => false },
    });
    const fold = EvaluationRunFoldProjection.create({
      store: { store: async () => {}, get: async () => ({ kind: "empty" as const }) },
    });
    const runOf = async (input: { traceId: string; batch?: typeof WINDOW }) => {
      const [event] = await intent.handle(
        buildExecuteCommand({
          tenantId: PROJECT,
          evaluationId: `eval-${input.traceId}`,
          evaluatorId: monitor.id,
          traceId: input.traceId,
          isGuardrail: false,
          ...(input.batch ? { batch: input.batch } : {}),
        }),
      );
      if (!event || !isEvaluationReportedEvent(event)) throw new Error("no reported event");
      return fold.handleEvaluationReported(event, fold.init());
    };

    expect((await runOf({ traceId: "trace-batch", batch: WINDOW })).batchPeriodEnd).toBe(
      WINDOW.periodEndMs,
    );
    expect((await runOf({ traceId: "trace-online" })).batchPeriodEnd).toBeNull();
  });

  /** @scenario "Each judged, capped, skipped or failed batch item counts toward its window" */
  it("counts an item skipped before its judge call as skipped toward its window", async () => {
    const monitor = buildMonitor({ id: "monitor-batch", projectId: PROJECT });
    const deps = buildExecutionDeps({ monitor });
    const intent = EvaluationExecutionIntentService.create({
      ...deps,
      confirmedOrganization: { allowsUnattendedSpend: async () => false },
    });

    const [event, ...others] = await intent.handle(
      buildExecuteCommand({
        tenantId: PROJECT,
        evaluationId: "eval-skipped",
        evaluatorId: monitor.id,
        traceId: "trace-skipped",
        isGuardrail: false,
        batch: WINDOW,
      }),
    );

    expect(others).toEqual([]);
    if (!event || !isEvaluationReportedEvent(event)) throw new Error("no reported event");
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    expect(event.data.batchPeriodEnd).toBe(WINDOW.periodEndMs);
    const { status, reason = null } = event.data;
    expect(
      batchCountsOfRuns([{ traceId: "trace-skipped", status, reason, updatedAt: 1 }]),
    ).toMatchObject({ judged: 0, capped: 0, skipped: 1, failed: 0 });
  });

  it("drops an item with the editor flag off", async () => {
    const harness = matchHarness({ withMicrobatch: true, flag: false });

    const { deps } = await prepare({ monitor: batchMonitor(), harness, overrides: ITEM });

    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });
});
