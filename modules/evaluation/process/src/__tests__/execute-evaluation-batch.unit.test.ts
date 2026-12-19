/**
 * @vitest-environment node
 * A batch item: one row a window's statement matched, judged with the variables it carried.
 * ADR-261.
 * @see modules/evaluation/specs/online-evaluation-batch-level.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { BATCH_SKIP } from "../rules/evaluation-batch.rules.ts";
import { buildMonitor } from "./support/evaluation-execution.fixtures.ts";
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

  it("drops an item with the editor flag off", async () => {
    const harness = matchHarness({ withMicrobatch: true, flag: false });

    const { deps } = await prepare({ monitor: batchMonitor(), harness, overrides: ITEM });

    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });
});
