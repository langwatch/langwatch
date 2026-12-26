/** @see modules/automation/specs/trigger-query-microbatch.feature */
import {
  LangWatchQLAppFunctionKeyCapError,
  LangWatchQLResultTooLargeError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import { microbatchPlan, tracesRowsPlan } from "../../__tests__/testing.ts";
import {
  matchedTriggerMicrobatchSlots,
  parseTriggerMicrobatchEntry,
  selectsEvaluationId,
  selectsTraceId,
  TRIGGER_MICROBATCH_TICK_MS,
  TRIGGER_MICROBATCH_WINDOW_LEAD_MS,
  triggerMicrobatchFate,
  triggerMicrobatchPassSplit,
  triggerMicrobatchRetryAt,
  triggerMicrobatchSlotOf,
  triggerMicrobatchWindowOf,
} from "../automation-microbatch.rules.ts";
import { runsOnTriggerMicrobatch } from "../trigger-match-path.rules.ts";

const entry = (traceId: string, evaluationId: string | null = null, occurredAt = 1_000) => ({
  traceId,
  evaluationId,
  occurredAt,
  ticks: 0,
});

describe("trigger micro-batch rules", () => {
  /** @scenario "An id kept for the next trigger tick is due by it, however late the run started" */
  it.each([0, 1_000, 31_000, 59_998])(
    "keeps an id until after a run that started %i ms late and no longer than the next tick",
    (lateMs) => {
      const tickAt = Date.UTC(2026, 11, 24, 9, 15);
      const startedAt = tickAt + lateMs;
      const retryAt = triggerMicrobatchRetryAt({ tickAt, startedAt });

      expect(retryAt).toBeGreaterThan(startedAt);
      expect(retryAt).toBeLessThanOrEqual(tickAt + TRIGGER_MICROBATCH_TICK_MS);
    },
  );

  it("runs a rows plan that needs ClickHouse on the micro-batch, and no other", () => {
    expect(runsOnTriggerMicrobatch(microbatchPlan())).toBe(true);
    expect(runsOnTriggerMicrobatch(tracesRowsPlan("metadata.cost:>1"))).toBe(false);
    expect(runsOnTriggerMicrobatch({ ...microbatchPlan(), shape: "value" })).toBe(false);
  });

  it("reads a stored entry, and nothing from one it cannot parse", () => {
    expect(parseTriggerMicrobatchEntry(JSON.stringify(entry("trace-1")))).toEqual(entry("trace-1"));
    expect(parseTriggerMicrobatchEntry("{not json")).toBeUndefined();
    expect(parseTriggerMicrobatchEntry(JSON.stringify({ traceId: "" }))).toBeUndefined();
  });

  it("slots a trace by its id and a result by its own id", () => {
    expect(triggerMicrobatchSlotOf({ subject: "traces", entry: entry("t", "e") })).toBe("t");
    expect(triggerMicrobatchSlotOf({ subject: "evaluations", entry: entry("t", "e") })).toBe("e");
  });

  it("knows whether a statement outputs TraceId", () => {
    expect(selectsTraceId([{ text: "TraceId", alias: null }])).toBe(true);
    expect(selectsTraceId([{ text: "t.TraceId", alias: "TraceId" }])).toBe(true);
    expect(selectsTraceId([{ text: "EvaluationId", alias: null }])).toBe(false);
    expect(selectsTraceId([{ text: "TraceId", alias: "id" }])).toBe(false);
  });

  it("knows whether a statement outputs EvaluationId", () => {
    expect(selectsEvaluationId([{ text: "EvaluationId", alias: null }])).toBe(true);
    expect(selectsEvaluationId([{ text: "TraceId", alias: null }])).toBe(false);
  });

  /** @scenario "A result row matches only its own queued result" */
  it("matches a queued result by its EvaluationId only, and a queued trace by its TraceId", () => {
    const queued = [
      { slot: "e1", entry: entry("t1", "e1") },
      { slot: "e2", entry: entry("t1", "e2") },
      { slot: "e3", entry: entry("t2", "e3") },
    ];
    const match = (rows: Record<string, unknown>[]) =>
      matchedTriggerMicrobatchSlots({ rows, queued });

    expect(match([{ TraceId: "t1", EvaluationId: "e2" }])).toEqual(new Set(["e2"]));
    expect(match([{ TraceId: "t1", EvaluationId: "e-old" }])).toEqual(new Set());
    expect(match([{ TraceId: "t1", EvaluationId: null }])).toEqual(new Set());
    expect(match([{ Other: 1 }])).toEqual(new Set());
  });

  /** @scenario "A stored statement that selects no EvaluationId still matches its trace's results" */
  it("matches every queued result of a trace for a row with no EvaluationId column", () => {
    const queued = [
      { slot: "e1", entry: entry("t1", "e1") },
      { slot: "e2", entry: entry("t1", "e2") },
      { slot: "e3", entry: entry("t2", "e3") },
    ];

    expect(matchedTriggerMicrobatchSlots({ rows: [{ TraceId: "t1" }], queued })).toEqual(
      new Set(["e1", "e2"]),
    );
  });

  /** @scenario "A result row matches only its own queued result" */
  it("matches a queued trace whose row names an EvaluationId no result is queued under", () => {
    const queued = [{ slot: "t1", entry: entry("t1", null) }];

    expect(
      matchedTriggerMicrobatchSlots({ rows: [{ TraceId: "t1", EvaluationId: "x" }], queued }),
    ).toEqual(new Set(["t1"]));
    expect(matchedTriggerMicrobatchSlots({ rows: [{ TraceId: "t1" }], queued })).toEqual(
      new Set(["t1"]),
    );
  });

  it("lets a projected trace go, and retries the rest up to the third tick", () => {
    const fate = (input: Partial<Parameters<typeof triggerMicrobatchFate>[0]>) =>
      triggerMicrobatchFate({
        subject: "traces",
        isProjected: true,
        hasFailed: false,
        ticks: 0,
        ...input,
      });
    expect(fate({})).toBe("leave");
    expect(fate({ isProjected: false })).toBe("retry");
    expect(fate({ hasFailed: true, ticks: 1 })).toBe("retry");
    expect(fate({ isProjected: false, ticks: 2 })).toBe("expire");
    expect(fate({ subject: "evaluations" })).toBe("retry");
  });

  it("halves a pass refused for its size, sizes to a key cap, and gives up on one id", () => {
    expect(
      triggerMicrobatchPassSplit({ size: 4, error: new LangWatchQLResultTooLargeError(1) }),
    ).toEqual({ kind: "split", size: 2 });
    expect(triggerMicrobatchPassSplit({ size: 5 })).toEqual({ kind: "split", size: 3 });
    expect(
      triggerMicrobatchPassSplit({
        size: 100,
        error: new LangWatchQLAppFunctionKeyCapError({
          keyKind: "thread",
          cap: 25,
          distinct: 100,
          functions: ["conversation"],
        }),
      }),
    ).toEqual({ kind: "split", size: 25 });
    expect(triggerMicrobatchPassSplit({ size: 4, error: new Error("down") })).toEqual({
      kind: "none",
    });
    expect(
      triggerMicrobatchPassSplit({ size: 1, error: new LangWatchQLResultTooLargeError(1) }),
    ).toEqual({ kind: "none" });
  });

  it("opens the pass window a day before the earliest queued id", () => {
    expect(triggerMicrobatchWindowOf([entry("a", null, 5_000), entry("b", null, 3_000)])).toEqual({
      fromMs: 3_000 - TRIGGER_MICROBATCH_WINDOW_LEAD_MS,
    });
  });
});
