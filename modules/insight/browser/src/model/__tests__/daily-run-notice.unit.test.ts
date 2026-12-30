/**
 * What the Insights inbox says of a board's daily run that failed or never finished.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */

import type { InsightBoardDailyRun, InsightDailyRunSetting } from "@langwatch/insight-contract";
import { describe, expect, it } from "vitest";

import { dailyRunNotices } from "../daily-run-notice.ts";

const DAY_MS = 86_400_000;
/** 12:34 UTC on 9 July 2026. */
const NOW = Date.UTC(2026, 6, 9, 12, 34);
const COSTS = { kind: "dashboard", id: "dashboard-1", name: "Costs" } as const;

type LastRun = NonNullable<InsightDailyRunSetting["lastRun"]>;

function boardRun({
  lastRun,
  state = "on",
  lostRun = null,
}: {
  lastRun: Partial<LastRun> | null;
  state?: InsightDailyRunSetting["state"];
  lostRun?: InsightDailyRunSetting["lostRun"];
}): InsightBoardDailyRun {
  return {
    board: COSTS,
    setting: {
      state,
      settings: { hour: 9, timezone: "UTC", maxInsights: 3 },
      lastRun:
        lastRun === null
          ? null
          : {
              at: NOW - DAY_MS,
              outcome: "failed",
              reason: "timeout",
              filedCount: 0,
              renewedCount: 0,
              conversationId: "conversation-1",
              runId: "run-1",
              ...lastRun,
            },
      offReason: null,
      runInFlight: null,
      lostRun,
    },
  };
}

const textsOf = (runs: InsightBoardDailyRun[]) =>
  dailyRunNotices({ runs, now: NOW }).map(({ text }) => text);

describe("given a board whose daily run is on", () => {
  describe("when its last run timed out yesterday", () => {
    /** @scenario "A failed run shows in the Insights inbox" */
    it("says yesterday's run timed out, filed nothing, and when it runs again", () => {
      expect(textsOf([boardRun({ lastRun: {} })])).toEqual([
        "Yesterday's daily run for Costs timed out. Nothing was filed; it runs again around 09:00 UTC.",
      ]);
    });
  });

  describe("when its last run filed a problem with the board, then timed out", () => {
    /** @scenario "A run that filed a board problem never says nothing was filed" */
    it("says how many it filed", () => {
      expect(textsOf([boardRun({ lastRun: { filedCount: 1 } })])).toEqual([
        "Yesterday's daily run for Costs timed out. Filed 1 new; it runs again around 09:00 UTC.",
      ]);
    });
  });

  describe("when its last run failed and what it filed is not known", () => {
    /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
    it("says what went wrong and when it runs again, and nothing of what it filed", () => {
      expect(textsOf([boardRun({ lastRun: { filedCount: null } })])).toEqual([
        "Yesterday's daily run for Costs timed out. It runs again around 09:00 UTC.",
      ]);
    });
  });

  describe("when its last run failed today, or several days ago", () => {
    /** @scenario "A failed run shows in the Insights inbox" */
    it("names the cause, and the day when it was not today or yesterday", () => {
      expect(
        textsOf([
          boardRun({ lastRun: { at: NOW - 60_000, reason: "bad_output" } }),
          boardRun({ lastRun: { at: NOW - 3 * DAY_MS, reason: "needs_input" } }),
        ]),
      ).toEqual([
        "Today's daily run for Costs couldn't read the board's data, or gave no answer to file. Nothing was filed; it runs again around 09:00 UTC.",
        "The daily run for Costs on Jul 6 stopped at a question nobody was there to answer. Nothing was filed; it runs again around 09:00 UTC.",
      ]);
    });
  });

  describe("when its newest run started and never finished", () => {
    /** @scenario "A run that never finished says so on the board" */
    it("says it never finished, from when it started", () => {
      const lostRun = { runId: "run-2", startedAt: NOW - 2 * 60 * 60_000 };

      const run = boardRun({ lastRun: { outcome: "filed", reason: null, filedCount: 2 }, lostRun });

      expect(textsOf([run])).toEqual([
        "Today's daily run for Costs never finished. It runs again around 09:00 UTC.",
      ]);
    });
  });

  describe("when a later run filed, found nothing new or was skipped", () => {
    /** @scenario "A failed run's notice goes once a later run succeeds" */
    it("says nothing", () => {
      expect(
        textsOf([
          boardRun({ lastRun: { outcome: "filed", reason: null, filedCount: 1 } }),
          boardRun({ lastRun: { outcome: "nothing", reason: null } }),
          boardRun({ lastRun: { outcome: "skipped", reason: "board_empty" } }),
          boardRun({ lastRun: null }),
        ]),
      ).toEqual([]);
    });
  });
});

describe("given a board whose daily run is off", () => {
  /** @scenario "A failed run shows in the Insights inbox" */
  it("says nothing of its failed last run: no run is coming to try again", () => {
    expect(textsOf([boardRun({ lastRun: {}, state: "off" })])).toEqual([]);
  });
});
