/**
 * The fold's diff against live rows reads a group's sign sum only as live or not: a lagging
 * replica skews the sum, so no write is ever sized by it (trace ADR-003).
 * @see specs/trace/trace-evaluation-analytics.feature
 */
import { describe, expect, it } from "vitest";

import {
  EVALUATED_TRACE_WAIT_MS,
  evaluatedTraceRetryAfterMs,
  type LiveTraceEvaluationAnalyticsRow,
  evaluatedTraceWaitOf,
  type TraceEvaluationAnalyticsRow,
  traceEvaluationRowWrites,
} from "../trace-evaluation-analytics.rules.ts";

const WRITTEN_AT_MS = 1_760_000_000_000;
const NOW_MS = WRITTEN_AT_MS + 60_000;

const current: TraceEvaluationAnalyticsRow = {
  tenantId: "tenant-row-writes",
  traceId: "trace-row-writes",
  evaluationId: "evaluation-1",
  occurredAtMs: WRITTEN_AT_MS - 1_000,
  traceOccurredAtMs: WRITTEN_AT_MS - 2_000,
  evaluatorName: "Faithfulness",
  status: "processed",
  isGuardrail: false,
  passed: true,
  label: null,
  origin: null,
  traceOrigin: "application",
  customerId: null,
  topicId: "topic-billing",
  labels: [],
  metadataTopic: "",
  metadataDocumentType: "",
  metadataLanguage: "",
  metadataTeam: "",
  metadataFlow: "",
  metadataSegment: "",
  metadataPromptVersion: "",
};

function liveGroup({
  row,
  revision,
  signSum,
}: {
  row: TraceEvaluationAnalyticsRow;
  revision: number;
  signSum: number;
}): LiveTraceEvaluationAnalyticsRow {
  return { row, revision, signSum, updatedAtMs: WRITTEN_AT_MS, retentionDays: 30 };
}

function writesFor({
  wanted,
  live,
}: {
  wanted: TraceEvaluationAnalyticsRow;
  live: LiveTraceEvaluationAnalyticsRow[];
}) {
  return traceEvaluationRowWrites({
    wanted: [wanted],
    live,
    updatedAtMs: NOW_MS,
    retentionDays: 30,
  });
}

describe("traceEvaluationRowWrites", () => {
  describe("given the current row live and old content reading as a group summing to -1", () => {
    /** @scenario "A live group whose signs sum to -1 writes no repair +1" */
    it("writes nothing, leaving the -1 to cancel its lagging +1", () => {
      const live = [
        liveGroup({ row: { ...current, topicId: "topic-old" }, revision: 1, signSum: -1 }),
        liveGroup({ row: current, revision: 2, signSum: 1 }),
      ];

      expect(writesFor({ wanted: current, live })).toEqual([]);
    });
  });

  describe("given the current row reading as one group summing to 2", () => {
    const live = [liveGroup({ row: current, revision: 1, signSum: 2 })];

    /** @scenario "A live group whose signs sum to 2 writes no extra -1" */
    it("writes nothing while the row is unchanged", () => {
      expect(writesFor({ wanted: current, live })).toEqual([]);
    });

    /** @scenario "A live group whose signs sum to 2 writes no extra -1" */
    it("retracts it once and writes the new row at the next revision when it changes", () => {
      const changed = { ...current, topicId: "topic-refunds" };

      expect(writesFor({ wanted: changed, live })).toEqual([
        { row: current, sign: -1, revision: 1, updatedAtMs: WRITTEN_AT_MS, retentionDays: 30 },
        { row: changed, sign: 1, revision: 2, updatedAtMs: NOW_MS, retentionDays: 30 },
      ]);
    });
  });
});

describe("evaluatedTraceRetryAfterMs", () => {
  describe("given an evaluation whose trace is not stored when it is first handled", () => {
    /** @scenario "An evaluation of a trace not stored yet looks again a minute later, then every quarter hour" */
    it("looks again after a minute, as a late trace is most often one export behind", () => {
      expect(evaluatedTraceRetryAfterMs(0)).toBe(60_000);
      expect(evaluatedTraceRetryAfterMs(59_999)).toBe(60_000);
    });

    /** @scenario "An evaluation of a trace not stored yet looks again a minute later, then every quarter hour" */
    it("then looks every quarter hour", () => {
      expect(evaluatedTraceRetryAfterMs(60_000)).toBe(15 * 60_000);
      expect(evaluatedTraceRetryAfterMs(46 * 60_000)).toBe(15 * 60_000);
    });

    /** @scenario "An evaluation of a trace not stored yet looks again a minute later, then every quarter hour" */
    it("looks five times within the hour, then once more to give up", () => {
      const looks: number[] = [];
      let waitedMs = 0;
      while (waitedMs <= EVALUATED_TRACE_WAIT_MS) {
        looks.push(waitedMs / 60_000);
        waitedMs += evaluatedTraceRetryAfterMs(waitedMs);
      }

      expect(looks).toEqual([0, 1, 16, 31, 46]);
      expect(waitedMs).toBeGreaterThan(EVALUATED_TRACE_WAIT_MS);
    });
  });
});

describe("evaluatedTraceWaitOf", () => {
  /** @scenario "An evaluation naming no trace is not retried" */
  it.each([
    ["a blank id", "   "],
    ["an empty id", ""],
    ["no id", null],
  ])("never waits for %s", (_, traceId) => {
    expect(evaluatedTraceWaitOf(traceId)).toBe("none");
  });

  /** @scenario "Every blank-id check in trace gives the rule's answer" */
  it.each([
    ["an id of NUL bytes", "\u0000\u0000"],
    ["NUL bytes inside spaces", " \u0000 "],
  ])("never waits for %s, as trace's addressing rule says", (_, traceId) => {
    expect(evaluatedTraceWaitOf(traceId)).toBe("none");
  });

  /** @scenario "An evaluation naming the all-zero trace looks for it once" */
  it.each([
    ["the W3C all-zero id", "00000000000000000000000000000000"],
    ["a nil UUID", "00000000-0000-0000-0000-000000000000"],
    ["a single zero", "0"],
  ])("looks once for %s", (_, traceId) => {
    expect(evaluatedTraceWaitOf(traceId)).toBe("once");
  });

  it.each([
    ["a W3C id", "4bf92f3577b34da6a3ce929d0e0e4736"],
    ["an SDK's own id", "trace_7Vb2kQ"],
    ["an id that only starts with zeros", "00000000000000000000000000000001"],
  ])("waits on the ladder for %s", (_, traceId) => {
    expect(evaluatedTraceWaitOf(traceId)).toBe("ladder");
  });
});
