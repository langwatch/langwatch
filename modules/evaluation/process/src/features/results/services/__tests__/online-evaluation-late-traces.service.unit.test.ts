/** @vitest-environment node */

/**
 * The count of traces that arrived too late, per online evaluation.
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { OnlineEvaluationLateTracesService } from "../online-evaluation-late-traces.service.ts";

const PROJECT = "project-late-traces";
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_MS = Date.parse("2026-09-10T12:00:00.000Z");

const arriving = (overrides: { id: string } & Record<string, unknown>) =>
  buildMonitor({
    projectId: PROJECT,
    createdAt: new Date(NOW_MS - 30 * DAY_MS),
    executionMode: "ON_MESSAGE",
    ...overrides,
  });

function count(input: {
  monitors: ReturnType<typeof arriving>[];
  countLateTraces: TraceApi["countLateTraces"];
}) {
  return OnlineEvaluationLateTracesService.create({
    traces: createApiFixture<TraceApi>({ countLateTraces: input.countLateTraces }),
    timeoutMs: 100,
  }).countByMonitor({
    projectId: PROJECT,
    monitors: input.monitors,
    startMs: NOW_MS - 7 * DAY_MS,
    endMs: NOW_MS,
  });
}

describe("OnlineEvaluationLateTracesService", () => {
  /** @scenario "The Results tab carries how many traces arrived too late since the evaluation was created" */
  it("asks once for all evaluations, each from its creation or the window's start", async () => {
    const countLateTraces = vi.fn<TraceApi["countLateTraces"]>(async () => [120, 7]);
    const created = NOW_MS - 2 * DAY_MS;

    const counts = await count({
      monitors: [arriving({ id: "old" }), arriving({ id: "new", createdAt: new Date(created) })],
      countLateTraces,
    });

    expect([...counts]).toEqual([
      ["old", 120],
      ["new", 7],
    ]);
    expect(countLateTraces.mock.calls).toEqual([
      [{ projectId: PROJECT, since: [NOW_MS - 7 * DAY_MS, created], until: NOW_MS }],
    ]);
  });

  /** @scenario "An evaluation that does not judge arriving traces carries no late traces" */
  it("counts none for a paused, a guardrail or a batch-level evaluation", async () => {
    const countLateTraces = vi.fn<TraceApi["countLateTraces"]>(async () => [120]);

    const counts = await count({
      monitors: [
        arriving({ id: "paused", enabled: false }),
        arriving({ id: "guardrail", executionMode: "AS_GUARDRAIL" }),
        arriving({ id: "batch", level: "batch" }),
      ],
      countLateTraces,
    });

    expect(counts.size).toBe(0);
    expect(countLateTraces).not.toHaveBeenCalled();
  });

  /**
   * @scenario "Results are still read when the late traces cannot be counted"
   * @scenario "Results do not wait for a slow count of late traces"
   */
  it.each([
    { read: "fails", countLateTraces: () => Promise.reject(new Error("ClickHouse is down")) },
    { read: "never answers", countLateTraces: () => new Promise<number[]>(() => undefined) },
  ])("answers without a count when its read $read", async ({ countLateTraces }) => {
    const counts = await count({ monitors: [arriving({ id: "judge" })], countLateTraces });

    expect(counts.size).toBe(0);
  });
});
