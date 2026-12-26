/**
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  LAST_SEVEN_DAYS,
  LATEST_BATCH_RANGE,
  type TestRange,
  testCountOf,
  testPlanLineOf,
  testRangeInEffect,
  testRangeIssueOf,
  testRangeLabelOf,
  testRequestsOf,
  testWindowOf,
} from "../online-evaluation-test-range.ts";

const custom = (start: string, end: string): TestRange => ({ kind: "custom", start, end });
const rows = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("given a picked range", () => {
  /** @scenario "A custom range that cannot be read says why" */
  it("names what is wrong with a custom range and sends no window for it", () => {
    const unfinished = custom("", "2026-12-05T00:00");
    const reversed = custom("2026-12-05T00:00", "2026-12-01T00:00");
    const tooLong = custom("2026-01-01T00:00", "2026-12-01T00:00");

    expect(testRangeIssueOf(unfinished)).toBe("Pick a start and an end date.");
    expect(testRangeIssueOf(reversed)).toBe("The start date must be before the end date.");
    expect(testRangeIssueOf(tooLong)).toBe("Pick a range of 90 days or shorter.");
    expect([unfinished, reversed, tooLong].map(testWindowOf)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(testRangeLabelOf(unfinished)).toBe("Custom");
  });

  /** @scenario "Test it reads the range the member picks" */
  it("starts on the last 7 days, and at batch level on the latest batch", () => {
    expect(testRangeInEffect({ picked: undefined, isBatch: false })).toBe(LAST_SEVEN_DAYS);
    expect(testRangeInEffect({ picked: undefined, isBatch: true })).toBe(LATEST_BATCH_RANGE);
    expect(testRangeInEffect({ picked: LATEST_BATCH_RANGE, isBatch: false })).toBe(LAST_SEVEN_DAYS);
    expect(testWindowOf(LAST_SEVEN_DAYS)).toEqual({ days: 7 });
    expect(testWindowOf(LATEST_BATCH_RANGE)).toBeUndefined();
  });
});

describe("given the line under the menus", () => {
  const estimate = { matchedPerDay: 177.14, costPerCallUsd: 0.0004 };
  const lineOf = (over: Partial<Parameters<typeof testPlanLineOf>[0]> = {}) =>
    testPlanLineOf({ listed: 5, hasMore: true, range: LAST_SEVEN_DAYS, estimate, ...over });

  /** @scenario "Test it says how many matched and what a run is expected to cost" */
  it("counts the matches only where the estimate already did", () => {
    expect(lineOf()).toBe("Latest 5 of about 1,240 · under $0.01 to run");
    expect(lineOf({ range: { kind: "preset", key: "30" } })).toBe(
      "Latest 5 listed, more matched · under $0.01 to run",
    );
    expect(lineOf({ range: LATEST_BATCH_RANGE, estimate: {} })).toBe("5 listed, more matched");
    expect(lineOf({ listed: 50, hasMore: false })).toBe("about $0.02 to run");
    expect(lineOf({ listed: 0, hasMore: false })).toBe("");
  });

  /** @scenario "Test it says its calls are billed when a judge call has no price" */
  it("says each call is billed only when its price is not known", () => {
    expect(lineOf({ estimate: { isUnpriced: true } })).toBe(
      "Latest 5 listed, more matched · Each call is billed as a test",
    );
    expect(lineOf({ hasMore: false, estimate: { costPerCallUsd: 0 } })).toBe("");
  });

  /** @scenario "Test it says how many matches its conditions were checked on when it lists too few" */
  it("counts the checked matches in place of the estimate", () => {
    expect(lineOf({ listed: 3, checkedMatches: 200, estimate: {} })).toBe(
      "3 of the first 200 match",
    );
  });
});

describe("given the examples of a run", () => {
  /** @scenario "Test it runs on as many examples as the member picks" */
  it("splits them so at most 10 are judged at once, over at most 10 requests", () => {
    for (const count of [5, 10, 20, 50]) {
      const { requests, atOnce } = testRequestsOf(rows(count));
      const size = requests[0]?.length ?? 0;
      expect(requests.flat()).toEqual(rows(count));
      expect(requests.length).toBeLessThanOrEqual(10);
      expect(size * atOnce).toBeLessThanOrEqual(10);
      expect(atOnce).toBeGreaterThanOrEqual(1);
    }
    expect(testCountOf({ value: "20", fallback: 5 })).toBe(20);
    expect(testCountOf({ value: "many", fallback: 5 })).toBe(5);
  });

  /** @scenario "A long list of rows is judged whole" */
  it("still judges every row past a hundred, at most 10 at once", () => {
    for (const count of [101, 750]) {
      const { requests, atOnce } = testRequestsOf(rows(count));
      expect(requests.flat()).toEqual(rows(count));
      expect((requests[0]?.length ?? 0) * atOnce).toBeLessThanOrEqual(10);
      expect(atOnce).toBeGreaterThanOrEqual(1);
    }
  });
});
