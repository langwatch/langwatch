/**
 * @vitest-environment node
 * The schedule of a batch online evaluation: five cron fields, each in its own range.
 */
import { describe, expect, it } from "vitest";

import { isFiveFieldCron, monitorScheduleSchema } from "../monitor-query.ts";

describe("a batch schedule's cron", () => {
  describe("when each field is in range", () => {
    /** @scenario "A schedule must be a five-field cron with every field in range" */
    it.each(["0 9 * * 1", "*/15 * * * *", "0 8-18/2 1,15 jan-jun mon-fri", "30 23 31 12 7"])(
      "accepts %s",
      (cron) => {
        expect(isFiveFieldCron(cron)).toBe(true);
      },
    );
  });

  describe("when a field is out of range or not a cron at all", () => {
    /** @scenario "A schedule must be a five-field cron with every field in range" */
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
