/**
 * How a latest result's title and duration read on the Results tab.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */

import type { OnlineEvaluationLatestResult } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { durationWordsOf, latestResultRowsOf } from "../online-evaluation-latest-results.ts";

const RAN_AT = Date.UTC(2026, 11, 14, 9, 5);

const result = (
  overrides: Partial<OnlineEvaluationLatestResult>,
): OnlineEvaluationLatestResult => ({
  evaluationId: "eval_1",
  traceId: "trace_1",
  traceName: null,
  durationMs: null,
  conversationId: null,
  occurredAt: RAN_AT,
  status: "processed",
  passed: true,
  score: null,
  label: null,
  details: null,
  ...overrides,
});

describe("durationWordsOf()", () => {
  /** @scenario "A duration reads in the largest units that fit" */
  it("reads milliseconds, seconds, minutes and hours", () => {
    expect(durationWordsOf(840)).toBe("840 ms");
    expect(durationWordsOf(4_200)).toBe("4.2 s");
    expect(durationWordsOf(42_000)).toBe("42 s");
    expect(durationWordsOf(192_000)).toBe("3 min 12 s");
    expect(durationWordsOf(180_000)).toBe("3 min");
    expect(durationWordsOf(3_900_000)).toBe("1 h 5 min");
  });
});

describe("latestResultRowsOf()", () => {
  /** @scenario "A latest result reads as its trace's name and duration, or as when it ran" */
  it("titles a row by name and duration, the name alone, or when it ran", () => {
    const rows = latestResultRowsOf({
      timeZone: "UTC",
      plan: "paid",
      results: [
        result({ evaluationId: "a", traceName: "Reschedule", durationMs: 192_000 }),
        result({ evaluationId: "b", traceName: "Lookup" }),
        result({ evaluationId: "c", durationMs: 500 }),
      ],
    });

    expect(rows.map((row) => row.title)).toEqual([
      "Reschedule, 3 min 12 s",
      "Lookup",
      "14 Dec, 09:05",
    ]);
    expect(rows.map((row) => row.when)).toEqual(Array(3).fill("14 Dec, 09:05"));
  });
});
