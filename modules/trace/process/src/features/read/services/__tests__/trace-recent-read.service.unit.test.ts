/**
 * One read of a trace shared by the evaluations that judge it.
 * @see modules/trace/specs/trace-recent-read.feature
 */
import type { Trace, TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { CODING_AGENT_ORIGIN } from "../../../claude-code/rules/claude-code-log-enrichment.rules.ts";
import type { TraceRemovalRow } from "../../../removal/rules/trace-removal.rules.ts";
import {
  RECENT_TRACE_MAX_BYTES,
  RECENT_TRACE_TTL_MS,
  TraceRecentReadService,
} from "../trace-recent-read.service.ts";

const projectId = "project-1";
const traceId = "trace-1";
const SEES_ALL = { canSeeCapturedInput: true, canSeeCapturedOutput: true };
const FILED_AT = 1_700_000_000_000;

type ReadTrace = Parameters<TraceRecentReadService["readTrace"]>[0]["read"];
type Stored = { spans: number; updatedAt: number; origin?: string; text?: string };

function traceOf({ spans, updatedAt, origin = "application", text = "hello" }: Stored): Trace {
  return {
    trace_id: traceId,
    project_id: projectId,
    metadata: { "langwatch.origin": origin },
    timestamps: { started_at: FILED_AT, inserted_at: FILED_AT, updated_at: updatedAt },
    input: { value: text },
    spans: Array.from({ length: spans }, (_, index) => ({
      type: "span",
      span_id: `span-${index}`,
      trace_id: traceId,
      timestamps: { started_at: FILED_AT, finished_at: FILED_AT + 1 },
    })),
  } as Trace;
}

/** What the fold counted, and what the store answers; both start as the same version. */
function setup({ maxBytes }: { maxBytes?: number } = {}) {
  const state = {
    now: 0,
    counted: { spanCount: 2, updatedAt: 1, occurredAt: FILED_AT } as TraceSummaryData | undefined,
    stored: { spans: 2, updatedAt: 1 } as Stored,
    removals: [] as Pick<TraceRemovalRow, "state">[],
  };
  const findRows = vi.fn(async () => state.removals as TraceRemovalRow[]);
  const service = TraceRecentReadService.create({
    summaries: { findCachedSummary: async () => (state.counted ? [state.counted] : []) },
    removals: { findRows },
    now: () => state.now,
    ...(maxBytes === undefined ? {} : { maxBytes }),
  });
  const read = vi.fn(async (_input: Parameters<ReadTrace>[0]): Promise<Trace[]> => [
    traceOf(state.stored),
  ]);
  const ask = (input: { traceId?: string; protections?: unknown } = {}) =>
    service.readTrace({ projectId, traceId, protections: SEES_ALL, read, ...input });
  return { state, service, read, ask, findRows };
}

describe("TraceRecentReadService", () => {
  describe("given ten evaluations of one trace", () => {
    /** @scenario "Evaluations that start together share one read" */
    it("reads the store once and hands each its own copy", async () => {
      const { read, ask } = setup();

      const answers = await Promise.all(Array.from({ length: 10 }, () => ask()));

      expect(read).toHaveBeenCalledTimes(1);
      expect(answers.every(([trace]) => trace?.spans.length === 2)).toBe(true);
      answers[0]![0]!.input = { value: "changed" };
      expect(answers[1]![0]!.input).toEqual({ value: "hello" });
      expect((await ask())[0]!.input).toEqual({ value: "hello" });
      expect(read).toHaveBeenCalledTimes(1);
    });

    it("lets each read for itself when the shared read fails", async () => {
      const { read, ask } = setup();
      read.mockRejectedValueOnce(new Error("store down"));

      const [first, second] = await Promise.allSettled([ask(), ask()]);

      expect(first.status).toBe("rejected");
      expect(second.status).toBe("fulfilled");
    });

    it("reads for each when the summary is not cached, so its version is not known", async () => {
      const { state, read, ask, service } = setup();
      state.counted = undefined;

      await Promise.all([ask(), ask()]);

      expect(read).toHaveBeenCalledTimes(2);
      expect(service.heldBytes).toBe(0);
    });
  });

  describe("given a held copy of the trace", () => {
    /** @scenario "A late span is read" */
    it("reads the trace again once another span is counted", async () => {
      const { state, read, ask } = setup();
      await ask();
      state.counted = { ...state.counted!, spanCount: 3 };
      state.stored = { spans: 3, updatedAt: 1 };

      expect((await ask())[0]!.spans).toHaveLength(3);
      expect(read).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A trace that changed without a new span is read again" */
    it("reads the trace again once it is updated", async () => {
      const { state, ask } = setup();
      await ask();
      state.counted = { ...state.counted!, updatedAt: 2 };
      state.stored = { spans: 2, updatedAt: 2, text: "renamed" };

      expect((await ask())[0]!.input).toEqual({ value: "renamed" });
    });

    /** @scenario "A copy is only answered to readers with the same content rules" */
    it("reads the trace again for a reader with other content rules", async () => {
      const { read, ask } = setup();
      await ask({ protections: { ...SEES_ALL, canSeeCapturedInput: false } });

      await ask({ protections: SEES_ALL });

      expect(read).toHaveBeenCalledTimes(2);
    });

    /** @scenario "A deleted or archived trace is never answered from a copy" */
    it.each(["deleted", "archived"] as const)("asks the store once it is %s", async (removal) => {
      const { state, read, ask } = setup();
      await ask();
      state.removals = [{ state: removal }];
      read.mockResolvedValue([]);

      await expect(ask()).resolves.toEqual([]);
    });

    it("asks the store when the removals cannot be read", async () => {
      const { read, ask, findRows } = setup();
      await ask();
      findRows.mockRejectedValueOnce(new Error("store down"));

      await ask();

      expect(read).toHaveBeenCalledTimes(2);
    });
  });

  describe("given a read that does not hold the whole version", () => {
    /** @scenario "A read that missed part of the trace is not kept" */
    it.each([
      ["a span is not stored yet", { spans: 1, updatedAt: 1 }],
      ["the stored summary is older", { spans: 2, updatedAt: 0 }],
      [
        "it is a coding agent's, whose log records have no version",
        { spans: 2, updatedAt: 1, origin: CODING_AGENT_ORIGIN },
      ],
    ])("keeps no copy when %s", async (_reason, stored) => {
      const { state, read, ask, service } = setup();
      state.stored = stored;

      await ask();
      await ask();

      expect(read).toHaveBeenCalledTimes(2);
      expect(service.heldBytes).toBe(0);
    });
  });

  describe("given a read that answered a value's preview", () => {
    /** @scenario "A read that answered a preview is neither shared nor kept" */
    it("reads for each waiting evaluation, and again for the next one", async () => {
      const { state, read, ask, service } = setup();
      state.stored = { spans: 2, updatedAt: 1, text: "the whole value" };
      read.mockImplementationOnce(async ({ onPreviewKept }) => {
        onPreviewKept?.();
        return [traceOf({ spans: 2, updatedAt: 1, text: "the preview" })];
      });

      const [first, waiting] = await Promise.all([ask(), ask()]);
      expect(first[0]!.input).toEqual({ value: "the preview" });
      expect(waiting[0]!.input).toEqual({ value: "the whole value" });
      expect(service.heldBytes).toBe(0);

      expect((await ask())[0]!.input).toEqual({ value: "the whole value" });
      expect(read).toHaveBeenCalledTimes(3);
    });
  });

  describe("given a trace larger than one copy may be", () => {
    /** @scenario "A trace over eight megabytes is not kept" */
    it("reads the store for each evaluation and holds nothing", async () => {
      const { state, read, ask, service } = setup();
      state.stored = { spans: 2, updatedAt: 1, text: "x".repeat(RECENT_TRACE_MAX_BYTES) };

      await ask();
      await ask();

      expect(read).toHaveBeenCalledTimes(2);
      expect(service.heldBytes).toBe(0);
    });
  });

  describe("given a limit on the bytes held", () => {
    /** @scenario "The copies of a process stay within a fixed number of bytes" */
    it("drops the oldest copy first, and every copy after a minute", async () => {
      const probe = setup();
      await probe.ask();
      const size = probe.service.heldBytes;
      const { state, read, ask, service } = setup({ maxBytes: size * 2 });

      for (const id of ["a", "b", "c"]) await ask({ traceId: id });
      expect(service.heldBytes).toBe(size * 2);
      await ask({ traceId: "c" });
      expect(read).toHaveBeenCalledTimes(3);
      await ask({ traceId: "a" });
      expect(read).toHaveBeenCalledTimes(4);

      state.now = RECENT_TRACE_TTL_MS;
      state.stored = { spans: 0, updatedAt: 1 };
      await ask({ traceId: "not-kept" });
      expect(service.heldBytes).toBe(0);
    });
  });

  describe("given a summary that says when the trace started", () => {
    /** @scenario "A trace is read where its summary says it is filed" */
    it("bounds the read by that time, and reads without one when nothing is found", async () => {
      const { read, ask } = setup();
      read.mockResolvedValueOnce([]);

      const [trace] = await ask();

      expect(read.mock.calls.map(([{ occurredAt }]) => occurredAt)).toEqual([
        { from: FILED_AT, to: FILED_AT },
        undefined,
      ]);
      expect(trace?.trace_id).toBe(traceId);
    });
  });
});
