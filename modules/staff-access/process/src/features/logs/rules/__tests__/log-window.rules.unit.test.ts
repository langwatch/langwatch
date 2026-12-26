/** @see modules/staff-access/specs/staff-access-functions-logs.feature */
import { StaffFunctionBadInputError } from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { logWindowOf } from "../log-window.rules.ts";

const at = Temporal.Instant.from("2026-11-02T10:20:00Z");
const seconds = (iso: string) => Date.parse(iso) / 1000;

describe("logWindowOf", () => {
  /** @scenario "A log range is whole buckets of at most 7 days in the last 90" */
  it("widens to whole hours, and ends now when no end is named", () => {
    expect(logWindowOf({ since: "2026-11-02T08:10:00Z", at })).toEqual({
      startSeconds: seconds("2026-11-02T08:00:00Z"),
      endSeconds: seconds("2026-11-02T11:00:00Z"),
      stepSeconds: 3_600,
    });
  });

  it("takes exactly 7 days, 90 days ago", () => {
    const window = logWindowOf({
      since: "2026-08-04T10:20:00Z",
      until: "2026-08-11T10:20:00Z",
      stepSeconds: 86_400,
      at,
    });

    expect((window.endSeconds - window.startSeconds) / 86_400).toBe(8);
  });

  /** @scenario "A log range is whole buckets of at most 7 days in the last 90" */
  it.each([
    ["empty", { since: "2026-11-02T09:00:00Z", until: "2026-11-02T09:00:00Z" }],
    ["in the future", { since: "2026-11-02T09:00:00Z", until: "2026-11-02T10:20:01Z" }],
    ["over 7 days", { since: "2026-10-26T10:19:59Z" }],
    ["over 90 days old", { since: "2026-08-04T10:19:59Z", until: "2026-08-05T00:00:00Z" }],
    ["over 1000 buckets", { since: "2026-10-28T10:00:00Z", stepSeconds: 300 }],
  ])("refuses a range %s", (_name, range) => {
    expect(() => logWindowOf({ ...range, at })).toThrow(StaffFunctionBadInputError);
  });
});
