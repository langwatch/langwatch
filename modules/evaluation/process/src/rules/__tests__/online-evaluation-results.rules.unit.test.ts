/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 */
import { describe, expect, it } from "vitest";

import {
  activeDays,
  bucketStartOf,
  bucketStartsIn,
  failureReasonTextOf,
  rawFailureReasonsLimitOf,
  shownFailureReasons,
  DAY_MS,
  granularityFor,
  resultTimeZone,
  scoreHistogramOf,
  sumCounts,
  summaryWindow,
  totalsOf,
} from "../online-evaluation-results.rules.ts";

const at = (iso: string): number => Date.parse(iso);

describe("online evaluation results rules", () => {
  describe("granularityFor()", () => {
    /** @scenario "The chart's bucket follows the window's length" */
    it("charts a day by the hour, thirty days by the day and a year by the week", () => {
      const start = at("2026-01-01T00:00:00Z");
      expect(granularityFor({ startMs: start, endMs: start + DAY_MS })).toBe("hour");
      expect(granularityFor({ startMs: start, endMs: start + 30 * DAY_MS })).toBe("day");
      expect(granularityFor({ startMs: start, endMs: start + 365 * DAY_MS })).toBe("week");
    });
  });

  describe("bucketStartOf()", () => {
    /** @scenario "Days are cut in the reader's time zone" */
    it("starts a São Paulo day at its own midnight", () => {
      expect(
        bucketStartOf({
          ms: at("2026-12-13T23:30:00Z"),
          granularity: "day",
          timeZone: "America/Sao_Paulo",
        }),
      ).toBe(at("2026-12-13T03:00:00Z"));
    });

    it("starts a week on Monday and an hour on the hour", () => {
      const ms = at("2026-12-13T23:30:00Z");
      expect(bucketStartOf({ ms, granularity: "week", timeZone: "America/Sao_Paulo" })).toBe(
        at("2026-12-07T03:00:00Z"),
      );
      expect(bucketStartOf({ ms, granularity: "hour", timeZone: "UTC" })).toBe(
        at("2026-12-13T23:00:00Z"),
      );
    });
  });

  describe("resultTimeZone()", () => {
    /** @scenario "An unknown time zone reads as UTC" */
    it("reads a zone it does not know as UTC", () => {
      expect(resultTimeZone("Mars/Olympus_Mons")).toBe("UTC");
      expect(resultTimeZone(undefined)).toBe("UTC");
      expect(resultTimeZone("Europe/Amsterdam")).toBe("Europe/Amsterdam");
    });

    /** @scenario "An offset instead of a time zone reads as UTC" */
    it("reads an offset, which ClickHouse does not take as a zone, as UTC", () => {
      expect(resultTimeZone("+03:00")).toBe("UTC");
      expect(resultTimeZone("-05:30")).toBe("UTC");
    });
  });

  describe("bucketStartsIn()", () => {
    /** @scenario "Every run lands on the chart across a half-hour clock change" */
    it("lists the hour bucket of every run across Lord Howe's half-hour change", () => {
      const timeZone = "Australia/Lord_Howe";
      const startMs = at("2026-04-04T12:00:00Z");
      const endMs = at("2026-04-05T00:00:00Z");
      const starts = new Set(bucketStartsIn({ startMs, endMs, granularity: "hour", timeZone }));
      for (let ms = startMs; ms < endMs; ms += 5 * 60 * 1000) {
        expect(starts.has(bucketStartOf({ ms, granularity: "hour", timeZone }))).toBe(true);
      }
    });

    /** @scenario "Every run lands on the chart across a half-hour clock change" */
    it("lists the hour bucket of every run across Casey's three-hour jump", () => {
      const timeZone = "Antarctica/Casey";
      const startMs = at("2022-10-01T14:00:00Z");
      const endMs = at("2022-10-01T22:00:00Z");
      const starts = new Set(bucketStartsIn({ startMs, endMs, granularity: "hour", timeZone }));
      for (let ms = startMs; ms < endMs; ms += 5 * 60 * 1000) {
        const bucket = bucketStartOf({ ms, granularity: "hour", timeZone });
        expect(bucket).toBeLessThanOrEqual(ms);
        expect(starts.has(bucket)).toBe(true);
      }
    });

    it("lists every day the window overlaps, the partial first one included", () => {
      const starts = bucketStartsIn({
        startMs: at("2026-12-10T12:00:00Z"),
        endMs: at("2026-12-13T01:00:00Z"),
        granularity: "day",
        timeZone: "UTC",
      });
      expect(starts).toEqual([
        at("2026-12-10T00:00:00Z"),
        at("2026-12-11T00:00:00Z"),
        at("2026-12-12T00:00:00Z"),
        at("2026-12-13T00:00:00Z"),
      ]);
    });
  });

  describe("summaryWindow()", () => {
    it("starts at midnight six days back, so the list reads seven calendar days", () => {
      const nowMs = at("2026-12-13T10:00:00Z");
      const window = summaryWindow({ nowMs, timeZone: "UTC" });
      expect(window).toEqual({ start: at("2026-12-07T00:00:00Z"), end: nowMs });
      expect(
        bucketStartsIn({ ...toRange(window), granularity: "day", timeZone: "UTC" }),
      ).toHaveLength(7);
    });
  });

  describe("activeDays()", () => {
    /** @scenario "Cost and runs per day are spread over the days the evaluation could run" */
    it("spreads over the days since the evaluation was created inside the window", () => {
      const endMs = at("2026-12-13T00:00:00Z");
      expect(
        activeDays({ startMs: endMs - 7 * DAY_MS, endMs, createdAtMs: endMs - 2 * DAY_MS }),
      ).toBe(2);
      expect(
        activeDays({ startMs: endMs - 7 * DAY_MS, endMs, createdAtMs: endMs - 30 * DAY_MS }),
      ).toBe(7);
    });

    /** @scenario "A new evaluation's first hour is not multiplied into a day" */
    it("never spreads over less than one day", () => {
      const endMs = at("2026-12-13T00:00:00Z");
      expect(
        activeDays({ startMs: endMs - 7 * DAY_MS, endMs, createdAtMs: endMs - 60 * 60 * 1000 }),
      ).toBe(1);
    });
  });

  describe("scoreHistogramOf()", () => {
    it("cuts the range into equal bins, the last one closing on the highest score", () => {
      const histogram = scoreHistogramOf({
        min: 0,
        max: 1,
        counts: [1, 0, 0, 0, 0, 0, 0, 0, 0, 2],
      });
      expect(histogram?.bins).toHaveLength(10);
      expect(histogram?.bins[0]).toEqual({ from: 0, to: 0.1, count: 1 });
      expect(histogram?.bins[9]).toEqual({ from: 0.9, to: 1, count: 2 });
    });

    /** @scenario "Every score the same fills one bin" */
    it("puts every score in one bin when they are all the same", () => {
      expect(scoreHistogramOf({ min: 1, max: 1, counts: [4, 0, 0, 0, 0, 0, 0, 0, 0, 0] })).toEqual({
        min: 1,
        max: 1,
        bins: [{ from: 1, to: 1, count: 4 }],
      });
    });

    /** @scenario "An evaluation that never scored has no score spread" */
    it("has no spread when nothing scored", () => {
      expect(scoreHistogramOf(null)).toBeNull();
    });
  });
});

function toRange(window: { start: number; end: number }) {
  return { startMs: window.start, endMs: window.end };
}

describe("given buckets with labels named like object properties", () => {
  describe("when their counts are added", () => {
    /** @scenario "A label named like an object property counts like any other" */
    it("counts the labels constructor and __proto__", () => {
      const empty = sumCounts([]);
      const counts = sumCounts([
        { ...empty, labelCounts: { constructor: 2, ["__proto__"]: 1 } },
        { ...empty, labelCounts: { constructor: 1, ["__proto__"]: 3 } },
      ]);
      const labels = totalsOf({ counts, labelsShown: 10 }).labels;
      expect(labels.map(({ label, count }) => [label, count])).toEqual([
        ["__proto__", 4],
        ["constructor", 3],
      ]);
    });
  });
});

describe("shownFailureReasons", () => {
  it("sums texts that read the same once cut, most frequent first", () => {
    const shared = "y".repeat(210);
    expect(
      shownFailureReasons({
        stored: [
          { status: "error", message: `${shared} a`, count: 2 },
          { status: "error", message: "other", count: 3 },
          { status: "error", message: `${shared} b`, count: 2 },
          { status: "skipped", message: "no input", count: 1 },
        ],
        limit: 5,
      }),
    ).toEqual([
      { status: "error", message: `${"y".repeat(200)}…`, count: 4 },
      { status: "error", message: "other", count: 3 },
      { status: "skipped", message: "no input", count: 1 },
    ]);
  });
});

describe("failureReasonTextOf", () => {
  /** @scenario "A stored error carrying a key-shaped string reads without it" */
  it("redacts a key that crosses the shown length before cutting the text", () => {
    const keyName = ["api", "key"].join("_");
    const text = `${"x".repeat(188)} ${keyName}=abcdefgh`;

    const shown = failureReasonTextOf(text);

    expect(shown).not.toContain(`${keyName}=ab`);
    expect(Array.from(shown).length).toBeLessThanOrEqual(201);
  });
});

describe("rawFailureReasonsLimitOf", () => {
  it("reads enough raw texts that two cut to one beat a text counted whole, even for one shown", () => {
    const shared = "y".repeat(210);
    const raw = [
      { status: "skipped" as const, message: "distinct", count: 3 },
      { status: "skipped" as const, message: `${shared} a`, count: 2 },
      { status: "skipped" as const, message: `${shared} b`, count: 2 },
    ].slice(0, rawFailureReasonsLimitOf({ shown: 1 }));
    const [top] = shownFailureReasons({ stored: raw, limit: 1 });
    expect(top?.count).toBe(4);
  });
});
