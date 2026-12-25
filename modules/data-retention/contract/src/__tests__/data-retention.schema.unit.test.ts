import { describe, expect, it } from "vitest";

import {
  estimateBytesAboveIncludedRetention,
  GROWTH_RETENTION_OPTIONS,
  INDEFINITE_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  PLATFORM_DEFAULT_RETENTION_DAYS,
  platformDefaultRetentionDaysSchema,
  RETENTION_WEEK_DAYS,
  retentionDaysInputSchema,
  retentionDaysSchema,
} from "../data-retention.ts";

describe("retentionDaysSchema", () => {
  describe("given a whole-week value within the allowed range", () => {
    /** @scenario "A paid organization can save a retention as short as one week" */
    it("accepts the minimum of one week", () => {
      expect(MIN_RETENTION_DAYS).toBe(7);
      expect(retentionDaysSchema.validate(MIN_RETENTION_DAYS)).toBe(true);
    });

    it("accepts the UInt16-aligned ceiling", () => {
      expect(retentionDaysSchema.validate(MAX_RETENTION_DAYS)).toBe(true);
    });

    it("accepts an arbitrary whole-week value", () => {
      expect(retentionDaysSchema.validate(308)).toBe(true);
    });
  });

  describe("when the value is not a whole number of weeks", () => {
    // Every managed table is partitioned weekly (toYearWeek), so retention
    // must align to a 7-day boundary.
    it("rejects a day count that isn't a multiple of 7", () => {
      expect(retentionDaysSchema.validate(MIN_RETENTION_DAYS + 1)).toBe(false);
      expect(retentionDaysSchema.validate(50)).toBe(false);
    });
  });

  describe("when the value would overflow the ClickHouse UInt16 column", () => {
    // Regression: without an upper bound an admin could save e.g. 100002 days
    // to Postgres, then ingestion/retroactive writes silently wrap it on the
    // UInt16 `_retention_days` column (migration 00032). 100002 is a multiple
    // of 7, so only the max bound rejects it.
    it("rejects a whole-week count above the ceiling", () => {
      expect(retentionDaysSchema.validate(100002)).toBe(false);
      expect(retentionDaysSchema.validate(MAX_RETENTION_DAYS + RETENTION_WEEK_DAYS)).toBe(false);
    });
  });

  describe("when the value is below the minimum", () => {
    /** @scenario "A paid organization can save a retention as short as one week" */
    it("rejects anything shorter than one week and names the minimum", () => {
      expect(retentionDaysSchema.validate(MIN_RETENTION_DAYS - RETENTION_WEEK_DAYS)).toBe(false);
      const result = retentionDaysSchema.safeParse(3);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("Retention must be at least 7 days.");
    });
  });

  describe("given any whole-week value from one week up", () => {
    it("accepts the short weeks every paid plan may now pick", () => {
      for (const days of [7, 14, 21, 35, 42, 49, 63]) {
        expect(retentionDaysSchema.validate(days)).toBe(true);
      }
    });
  });

  describe("when the value is not an integer", () => {
    it("rejects it", () => {
      expect(retentionDaysSchema.validate(49.5)).toBe(false);
    });
  });
});

describe("retentionDaysInputSchema", () => {
  // The mutation input accepts the indefinite sentinel (0) IN ADDITION to a
  // finite override; the route authorizes the indefinite case (platform admins
  // only). The plain `retentionDaysSchema` (a tier value) still rejects 0.
  describe("given the indefinite sentinel", () => {
    it("accepts 0 (keep forever)", () => {
      expect(retentionDaysInputSchema.validate(INDEFINITE_RETENTION_DAYS)).toBe(true);
    });

    it("is rejected by the plain tier-value schema", () => {
      expect(retentionDaysSchema.validate(INDEFINITE_RETENTION_DAYS)).toBe(false);
    });
  });

  describe("given a finite value", () => {
    it("accepts a whole-week value at or above the minimum", () => {
      expect(retentionDaysInputSchema.validate(MIN_RETENTION_DAYS)).toBe(true);
      expect(retentionDaysInputSchema.validate(91)).toBe(true);
    });

    it("still rejects a sub-minimum non-zero value", () => {
      expect(retentionDaysInputSchema.validate(3)).toBe(false);
    });

    it("still rejects a value that isn't a whole number of weeks", () => {
      expect(retentionDaysInputSchema.validate(50)).toBe(false);
    });
  });
});

describe("Growth retention options", () => {
  it("keeps each round label at least as long as it says, within one week", () => {
    for (const option of GROWTH_RETENTION_OPTIONS) {
      const [count = "", unit = ""] = option.label.split(" ");
      const labelDays = Number.parseInt(count, 10) * (unit.startsWith("year") ? 365 : 1);
      expect(option.days % RETENTION_WEEK_DAYS).toBe(0);
      expect(option.days).toBeGreaterThanOrEqual(labelDays);
      expect(option.days - labelDays).toBeLessThan(RETENTION_WEEK_DAYS);
      expect(retentionDaysSchema.validate(option.days)).toBe(true);
    }
  });

  it("prices only the days above the 91 Growth includes", () => {
    const perDay = { totalBytes: 49e9, coveredDays: 49 };
    expect(estimateBytesAboveIncludedRetention({ ...perDay, retentionDays: 35 })).toBe(0);
    expect(estimateBytesAboveIncludedRetention({ ...perDay, retentionDays: 91 })).toBe(0);
    expect(estimateBytesAboveIncludedRetention({ ...perDay, retentionDays: 182 })).toBe(91e9);
  });
});

describe("PLATFORM_DEFAULT_RETENTION_DAYS", () => {
  // Stamped on every new row when a tenant has no override, and written into
  // the UInt16 `_retention_days` column / weekly-partition TTL, so it has to
  // obey the same bounds the schema enforces on a user-set override.
  it("is a whole number of weeks", () => {
    expect(PLATFORM_DEFAULT_RETENTION_DAYS % RETENTION_WEEK_DAYS).toBe(0);
  });

  it("sits within the allowed override range", () => {
    expect(PLATFORM_DEFAULT_RETENTION_DAYS).toBeGreaterThanOrEqual(MIN_RETENTION_DAYS);
    expect(PLATFORM_DEFAULT_RETENTION_DAYS).toBeLessThanOrEqual(MAX_RETENTION_DAYS);
    expect(retentionDaysSchema.validate(PLATFORM_DEFAULT_RETENTION_DAYS)).toBe(true);
  });
});

/**
 * Validates the platform default retention days shape; the environment guard
 * moved to the boot-time reader.
 */
describe("platformDefaultRetentionDaysSchema", () => {
  describe("given a whole-week value within the column's bounds", () => {
    it("accepts it", () => {
      expect(platformDefaultRetentionDaysSchema.validate(7)).toBe(true);
      expect(platformDefaultRetentionDaysSchema.validate(PLATFORM_DEFAULT_RETENTION_DAYS)).toBe(
        true,
      );
    });
  });

  describe("when the value is not a whole number of weeks", () => {
    it("rejects it, because retention is pruned by the weekly partition key", () => {
      const result = platformDefaultRetentionDaysSchema.safeParse(10);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain("whole number of weeks");
    });
  });

  describe("when the value would wrap the storage column", () => {
    it("rejects a week-aligned value above the ceiling", () => {
      expect(
        platformDefaultRetentionDaysSchema.validate(MAX_RETENTION_DAYS + RETENTION_WEEK_DAYS),
      ).toBe(false);
    });
  });

  describe("when the value is zero or negative", () => {
    it("rejects it, because the platform default is never the indefinite sentinel", () => {
      expect(platformDefaultRetentionDaysSchema.validate(0)).toBe(false);
      expect(platformDefaultRetentionDaysSchema.validate(-7)).toBe(false);
    });
  });
});
