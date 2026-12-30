/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { describe, expect, it } from "vitest";

import { usageDaysOf, usageRangeOf, usageWindowOf } from "../usage-range.ts";

const THE_14TH = Date.UTC(2026, 11, 14, 23, 59, 59);

describe("given a range and the time now", () => {
  /** @scenario "A range is whole UTC days with today the last" */
  it("runs a 7 day range from six days back to today, both ends inclusive", () => {
    expect(usageWindowOf({ range: "7d", nowMs: THE_14TH })).toEqual({
      fromDay: "2026-12-08",
      toDay: "2026-12-14",
    });
    expect(usageDaysOf({ window: usageWindowOf({ range: "7d", nowMs: THE_14TH }) })).toHaveLength(
      7,
    );
  });

  /** @scenario "A range is whole UTC days with today the last" */
  it("runs this month from the first to today", () => {
    expect(usageWindowOf({ range: "mtd", nowMs: THE_14TH })).toEqual({
      fromDay: "2026-12-01",
      toDay: "2026-12-14",
    });
  });

  /** @scenario "A range is whole UTC days with today the last" */
  it("counts the UTC day, not the reader's, just after midnight", () => {
    const justAfterMidnight = Date.UTC(2026, 11, 14, 0, 0, 1);
    expect(usageWindowOf({ range: "30d", nowMs: justAfterMidnight }).toDay).toBe("2026-12-14");
  });

  it("spans 30 and 90 days across a year end", () => {
    const january = Date.UTC(2027, 0, 5);
    expect(usageWindowOf({ range: "30d", nowMs: january }).fromDay).toBe("2026-12-07");
    expect(usageDaysOf({ window: usageWindowOf({ range: "90d", nowMs: january }) })).toHaveLength(
      90,
    );
  });

  /** @scenario "A range the address does not know reads as the default" */
  it("reads an unknown or missing range as the last 30 days", () => {
    expect(usageRangeOf({ value: "forever" })).toBe("30d");
    expect(usageRangeOf({ value: undefined })).toBe("30d");
    expect(usageRangeOf({ value: "90d" })).toBe("90d");
  });
});
