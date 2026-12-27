/** @see modules/trace/specs/trace-import.feature */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { isHistory } from "../trace-import-history.rules.ts";

const at = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;

describe("given the door's clock on the second day of a month", () => {
  const nowMs = at("2026-12-02T10:00:00Z");

  describe("when it asks whether a trace may be written with many others", () => {
    /** @scenario "A trace of the last two days is recorded span by span" */
    it.each([
      ["2026-11-01T00:00:00Z", "2026-11-30T09:59:59Z", true],
      ["2026-11-01T00:00:00Z", "2026-11-30T10:00:01Z", false],
      ["2026-11-30T23:00:00Z", "2026-11-30T23:00:00Z", false],
    ])("answers for one that ran from %s to %s: %s", (first, last, answer) => {
      const starts = { earliestMs: at(first), latestMs: at(last) };

      expect(isHistory({ starts, nowMs })).toBe(answer);
    });
  });
});
