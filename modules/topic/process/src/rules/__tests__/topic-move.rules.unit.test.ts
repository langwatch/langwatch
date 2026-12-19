/**
 * The move's cap rounding and its saved backfill position.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  backfillCheckpointOf,
  parseBackfillCheckpoint,
  topicMoveDailyCapUsd,
} from "../topic-move.rules.ts";

describe("topicMoveDailyCapUsd", () => {
  describe("given a daily spend whose double is a whole number of cents", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("adds no cent from float noise", () => {
      expect(topicMoveDailyCapUsd(0.55)).toBe(1.1);
      expect(topicMoveDailyCapUsd(0.6)).toBe(1.2);
    });
  });

  describe("given a daily spend with a fraction of a cent", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("rounds up to the next cent", () => {
      expect(topicMoveDailyCapUsd(0.55001)).toBe(1.11);
      expect(topicMoveDailyCapUsd(0.550000001)).toBe(1.11);
    });
  });

  describe("given little or no spend", () => {
    /** @scenario "A project with little or no clustering spend gets the floor of 1 USD" */
    it("answers the 1 USD floor", () => {
      expect(topicMoveDailyCapUsd(0)).toBe(1);
      expect(topicMoveDailyCapUsd(0.3)).toBe(1);
    });
  });
});

describe("the backfill's saved position", () => {
  describe("when a position with its window is saved and read back", () => {
    /** @scenario "A resumed backfill reads the window it started with" */
    it("returns the same window and last trace", () => {
      const saved = backfillCheckpointOf({
        window: { sinceMs: 100, beforeMs: 200 },
        after: [150, "trace:with:colons"],
      });

      expect(parseBackfillCheckpoint(saved)).toEqual({
        window: { sinceMs: 100, beforeMs: 200 },
        after: [150, "trace:with:colons"],
      });
    });
  });

  describe("when only the window is saved, before the first result", () => {
    it("returns the window and no last trace", () => {
      const saved = backfillCheckpointOf({ window: { sinceMs: 100, beforeMs: 200 } });

      expect(parseBackfillCheckpoint(saved)).toEqual({ window: { sinceMs: 100, beforeMs: 200 } });
    });
  });

  describe("given a position an earlier build saved without its window", () => {
    /** @scenario "A resumed backfill reads the window it started with" */
    it("reads the last trace and no window", () => {
      expect(parseBackfillCheckpoint("1765000000000:trace_b")).toEqual({
        after: [1765000000000, "trace_b"],
      });
      expect(parseBackfillCheckpoint(null)).toEqual({});
    });
  });
});
