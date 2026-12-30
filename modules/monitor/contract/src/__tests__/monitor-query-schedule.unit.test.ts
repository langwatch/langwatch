/**
 * @vitest-environment node
 * The schedule of a batch online evaluation: five cron fields, each in its own range.
 */
import { describe, expect, it } from "vitest";

import { cronRunsPerYear, isFiveFieldCron, monitorScheduleSchema } from "../monitor-query.ts";

describe("how often a cron fires in a mean year", () => {
  it.each([
    ["0 9 * * *", 365.2425],
    ["0 * * * *", 365.2425 * 24],
    ["*/15 8-9 * * *", 365.2425 * 8],
    ["0 9 * * 1", 365.2425 / 7],
    ["0 9 * * mon-fri", (365.2425 * 5) / 7],
    ["0 9 * * 0,7", 365.2425 / 7],
    ["0 9 1,15 * *", 24],
    ["0 9 31 * *", 7],
    ["0 9 29 feb *", 0.2425],
    // A day of month and a weekday together name either.
    ["0 9 1 jan 1", 1 + 30 / 7],
  ])("counts %s", (cron, runs) => {
    expect(cronRunsPerYear(cron)).toBeCloseTo(runs, 6);
  });
});

describe("a batch schedule's cron", () => {
  describe("when each field is in range", () => {
    it.each(["0 9 * * 1", "*/15 * * * *", "0 8-18/2 1,15 jan-jun mon-fri", "30 23 31 12 7"])(
      "accepts %s",
      (cron) => {
        expect(isFiveFieldCron(cron)).toBe(true);
      },
    );
  });

  describe("when a field is out of range or not a cron at all", () => {
    it.each([
      "99 99 99 99 99",
      "foo bar baz qux quux",
      "0 9 * *",
      "0 9 * * 1 2026",
      "0 24 * * *",
      "0 9 0 * *",
      "0 9 * 13 *",
      "0 9 * * 8",
      "0 18-8 * * *",
      "*/0 * * * *",
    ])("refuses %s", (cron) => {
      expect(isFiveFieldCron(cron)).toBe(false);
      expect(
        monitorScheduleSchema.validate({ cron, timezone: "Europe/Amsterdam", windowDays: 7 }),
      ).toBe(false);
    });
  });
});
