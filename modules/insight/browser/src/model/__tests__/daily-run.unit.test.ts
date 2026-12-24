/**
 * A board's daily run in words: its choices, when it runs and how the last run ended.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 * @see modules/insight/specs/insight-daily-run.feature
 */

import {
  type InsightDailyRunSetting,
  INSIGHT_DAILY_RUN_EXPIRY_MS,
  INSIGHT_RUN_FAILURE_REASONS,
  INSIGHT_RUN_RECORDED_SKIP_REASONS,
  INSIGHT_SCHEDULE_OFF_REASONS,
  type InsightRunReason,
} from "@langwatch/insight-contract";
import { describe, expect, it } from "vitest";

import {
  deadlineReadOf,
  defaultRunSettings,
  hourWords,
  type InsightLastRun,
  lastRunWords,
  lostRunWords,
  OFF_REASON_WORDS,
  requestedRunEndWords,
  requestedRunOf,
  RUN_HOURS,
  RUN_MAXIMUMS,
  runMaximum,
  runTimeWords,
  scheduleWords,
  SKIP_REASON_WORDS,
  zoneChoices,
  zoneLabel,
} from "../daily-run.ts";

const DAY_MS = 86_400_000;
/** 12:34 in Amsterdam, in summer: the same calendar day there as in UTC. */
const NOW = Date.UTC(2026, 6, 9, 10, 34);
const AMSTERDAM = "Europe/Amsterdam";

function lastRun(overrides: Partial<InsightLastRun> = {}): InsightLastRun {
  return {
    at: NOW,
    outcome: "nothing",
    reason: null,
    filedCount: 0,
    renewedCount: 0,
    conversationId: null,
    runId: "run-earlier",
    ...overrides,
  };
}

const words = (overrides: Partial<InsightLastRun>) =>
  lastRunWords({ lastRun: lastRun(overrides), now: NOW, timezone: AMSTERDAM });

describe("given the daily run's choices", () => {
  describe("when they are listed", () => {
    /** @scenario "A daily run takes any hour, a time zone and one of four maximums" */
    it("offers every hour of the day and the maximums 1, 3, 5 and 10", () => {
      expect(RUN_HOURS.map(hourWords)).toHaveLength(24);
      expect(hourWords(RUN_HOURS[0]!)).toBe("00:00");
      expect(hourWords(RUN_HOURS.at(-1)!)).toBe("23:00");
      expect([...RUN_MAXIMUMS]).toEqual([1, 3, 5, 10]);
    });

    /** @scenario "A daily run takes any hour, a time zone and one of four maximums" */
    it("starts a board at 09:00, the reader's own zone and at most 3", () => {
      expect(defaultRunSettings({ timezone: AMSTERDAM })).toEqual({
        hour: 9,
        timezone: AMSTERDAM,
        maxInsights: 3,
      });
    });

    /** @scenario "A daily run takes any hour, a time zone and one of four maximums" */
    it("reads a maximum the schedule does not take as the default", () => {
      expect(runMaximum(10)).toBe(10);
      expect(runMaximum(4)).toBe(3);
    });

    /** @scenario "A daily run takes any hour, a time zone and one of four maximums" */
    it("lists the reader's zone first and keeps a zone the run already has", () => {
      const own = zoneChoices({ own: AMSTERDAM, current: AMSTERDAM });
      expect(own.own).toBe(AMSTERDAM);
      expect(own.others).not.toContain(AMSTERDAM);
      expect(own.others).toContain("UTC");

      const kept = zoneChoices({ own: AMSTERDAM, current: "Pacific/Auckland" });
      expect(kept.others[0]).toBe("Pacific/Auckland");
    });

    /** @scenario "A daily run takes any hour, a time zone and one of four maximums" */
    it("names a zone by its place and its offset on the day", () => {
      expect(zoneLabel({ zone: AMSTERDAM, now: NOW })).toBe("Amsterdam time (UTC+2)");
      expect(zoneLabel({ zone: "America/Los_Angeles", now: NOW })).toBe("Los Angeles time (UTC-7)");
      expect(zoneLabel({ zone: "Asia/Kolkata", now: NOW })).toBe("Kolkata time (UTC+5:30)");
      expect(zoneLabel({ zone: "UTC", now: NOW })).toBe("UTC");
    });
  });
});

describe("given a run set for 9 in Europe/Amsterdam", () => {
  const settings = { hour: 9, timezone: AMSTERDAM, maxInsights: 3 } as const;

  describe("when its time is put in words", () => {
    /** @scenario "A run time is said as around its hour" */
    it("reads around 09:00 Amsterdam time", () => {
      expect(runTimeWords(settings)).toBe("around 09:00 Amsterdam time");
    });

    /** @scenario "A run time is said as around its hour" */
    it("says so in the schedule sentence, with the most it files", () => {
      expect(scheduleWords({ settings, hasWidgets: true })).toBe(
        "Langy reads this board for you every day around 09:00 Amsterdam time and files what stands out, at most 3 insights per run.",
      );
      expect(
        scheduleWords({ settings: { ...settings, maxInsights: 1 }, hasWidgets: true }),
      ).toMatch(/at most 1 insight per run\.$/);
    });
  });

  describe("when the board has no widgets", () => {
    /** @scenario "A board that is on with no widgets waits" */
    it("says there is nothing to read", () => {
      expect(scheduleWords({ settings, hasWidgets: false })).toBe(
        "This board has no widgets, so Langy has nothing to read. Add a widget and the next run reads it.",
      );
    });
  });
});

describe("given a board that is on", () => {
  describe("when no run settled yet", () => {
    /** @scenario "The dropdown says how the last run ended" */
    it("says no run yet", () => {
      expect(lastRunWords({ lastRun: null, now: NOW, timezone: AMSTERDAM })).toBe("No run yet.");
    });
  });

  describe("when the last run was today", () => {
    /** @scenario "The dropdown says how the last run ended" */
    it("names what it filed, at the time in the run's own zone", () => {
      expect(words({ outcome: "filed", filedCount: 2 })).toBe("Ran 12:34 · filed 2 new");
    });

    /** @scenario "The dropdown says how the last run ended" */
    it("says nothing new for a run Langy found no news in", () => {
      expect(words({ outcome: "nothing" })).toBe("Ran 12:34 · nothing new");
    });

    /** @scenario "The last run line says when a project had no new traces" */
    it("says there were no new traces, so Langy was not asked", () => {
      expect(words({ outcome: "nothing", reason: "no_new_traces" })).toBe(
        "Ran 12:34 · no new traces, so Langy was not asked",
      );
      expect(words({ outcome: "nothing", reason: null })).toBe("Ran 12:34 · nothing new");
    });

    /** @scenario "The dropdown says how many insights the last run saw again" */
    it("names what it saw again beside what it filed, and alone when it filed none", () => {
      expect(words({ outcome: "filed", filedCount: 2, renewedCount: 1 })).toBe(
        "Ran 12:34 · filed 2 new, seen again 1",
      );
      expect(words({ outcome: "nothing", renewedCount: 3 })).toBe("Ran 12:34 · seen again 3");
    });

    /** @scenario "A quiet day says how many of its queries failed or couldn't be confirmed" */
    it.each<[InsightLastRun["queries"], string]>([
      [{ tried: 3, failed: 1, unconfirmed: 1 }, "1 of 3 queries failed, 1 couldn't be confirmed"],
      [{ tried: 3, failed: 1, unconfirmed: 0 }, "1 of 3 queries failed"],
      [{ tried: 3, failed: 0, unconfirmed: 1 }, "1 of 3 queries couldn't be confirmed"],
      [{ tried: 2, failed: 0, unconfirmed: 1 }, "1 of 2 queries couldn't be confirmed"],
      [
        { tried: 4, failed: 2, unconfirmed: 1, isTriedUnknown: true },
        "2 queries failed, others couldn't be confirmed",
      ],
      [
        { tried: 3, failed: 1, unconfirmed: 1, isTriedUnknown: true },
        "1 query failed, others couldn't be confirmed",
      ],
      [
        { tried: 2, failed: 0, unconfirmed: 1, isTriedUnknown: true },
        "some queries couldn't be confirmed",
      ],
    ])("counts the queries apart on the line and to the person who asked", (queries, said) => {
      expect(words({ outcome: "nothing", queries })).toBe(`Ran 12:34 · nothing new · ${said}`);
      expect(words({ outcome: "filed", filedCount: 2, queries })).toBe(
        `Ran 12:34 · filed 2 new · ${said}`,
      );
      expect(requestedRunEndWords(lastRun({ outcome: "nothing", queries }))).toBe(
        `The run ended: nothing new; ${said}.`,
      );
    });

    /** @scenario "A run that confirmed no query never reads as a quiet day" */
    it.each<[InsightLastRun["queries"], string]>([
      [{ tried: 2, failed: 0, unconfirmed: 2 }, "couldn't confirm that any query worked"],
      [{ tried: 2, failed: 1, unconfirmed: 1 }, "couldn't confirm that any query worked"],
      [
        { tried: 1, failed: 0, unconfirmed: 1, isTriedUnknown: true },
        "couldn't confirm that any query worked",
      ],
      [{ tried: 0, failed: 0, unconfirmed: 0 }, "no query was run"],
    ])("never says nothing new when no query is known to have worked", (queries, said) => {
      expect(words({ outcome: "nothing", queries })).toBe(`Ran 12:34 · ${said}`);
      expect(words({ outcome: "filed", filedCount: 2, queries })).toBe(
        `Ran 12:34 · filed 2 new · ${said}`,
      );
      expect(requestedRunEndWords(lastRun({ outcome: "nothing", queries }))).toBe(
        `The run ended: ${said}.`,
      );
      expect(requestedRunEndWords(lastRun({ outcome: "nothing", renewedCount: 1, queries }))).toBe(
        `The run ended: seen again 1; ${said}.`,
      );
    });

    /** @scenario "A quiet day says how many of its queries failed or couldn't be confirmed" */
    it("says nothing of the queries when every one worked, or the run did not count them", () => {
      const allWorked = { tried: 2, failed: 0, unconfirmed: 0 };

      expect(words({ outcome: "nothing", queries: allWorked })).toBe("Ran 12:34 · nothing new");
      expect(words({ outcome: "nothing" })).toBe("Ran 12:34 · nothing new");
      expect(requestedRunEndWords(lastRun({ outcome: "nothing" }))).toBe(
        "The run ended: nothing new.",
      );
    });

    /** @scenario "A failed run names its cause on the board" */
    /** @scenario "A run that fails before it files anything says nothing was filed" */
    it.each<[InsightRunReason | null, string]>([
      ["timeout", "Timed out 12:34 · nothing was filed"],
      [
        "needs_input",
        "Stopped 12:34 · Langy asked a question nobody was there to answer; nothing was filed",
      ],
      ["turn_failed", "Failed 12:34 · Langy's turn ended in an error; nothing was filed"],
      [
        "turn_stopped",
        "Stopped 12:34 · Langy's turn was stopped before it finished; nothing was filed",
      ],
      [
        "bad_output",
        "Failed 12:34 · Langy couldn't read the board's data, or gave no answer to file; nothing was filed",
      ],
      ["rate_limited", "Failed 12:34 · Langy was too busy to take the run; nothing was filed"],
      ["error", "Failed 12:34 · the run hit an error; nothing was filed"],
      [null, "Failed 12:34 · nothing was filed"],
    ])("names why a run that failed as %s filed nothing", (reason, said) => {
      expect(words({ outcome: "failed", reason })).toBe(`${said}, the next run tries again`);
    });

    /** @scenario "A run that times out says it timed out" */
    it("says how long a timed-out run waited, from its start", () => {
      const startedAt = NOW - 25 * 60_000;

      expect(words({ outcome: "failed", reason: "timeout", startedAt })).toBe(
        "Timed out 12:34 after 25 min · nothing was filed, the next run tries again",
      );
    });

    /** @scenario "A failed run names its cause on the board" */
    it("has words of its own for every failure reason, and never says nothing new", () => {
      const said = INSIGHT_RUN_FAILURE_REASONS.map((reason) =>
        words({ outcome: "failed", reason }),
      );

      expect(new Set(said).size).toBe(INSIGHT_RUN_FAILURE_REASONS.length);
      for (const line of said) expect(line).not.toContain("nothing new");
    });

    /** @scenario "A run that never finished says so on the board" */
    it("says a run never finished, and nothing of what it filed", () => {
      expect(lostRunWords({ lostRun: { startedAt: NOW }, now: NOW, timezone: AMSTERDAM })).toBe(
        "Started 12:34, never finished · the next run tries again",
      );
    });

    /** @scenario "The dropdown says how the last run ended" */
    it.each(INSIGHT_RUN_RECORDED_SKIP_REASONS)(
      "says a run skipped as %s did not run, and why",
      (reason) => {
        expect(SKIP_REASON_WORDS[reason]).not.toBe("");
        expect(words({ outcome: "skipped", reason })).toBe(
          `Did not run 12:34 · ${SKIP_REASON_WORDS[reason]}`,
        );
      },
    );

    /** @scenario "The dropdown says how the last run ended" */
    it("has words of its own for every skip reason, retired ones included", () => {
      const said = INSIGHT_RUN_RECORDED_SKIP_REASONS.map((reason) => SKIP_REASON_WORDS[reason]);
      expect(new Set(said).size).toBe(INSIGHT_RUN_RECORDED_SKIP_REASONS.length);
    });

    /** @scenario "The dropdown says how the last run ended" */
    it("still answers for a skipped run that names no skip reason", () => {
      expect(words({ outcome: "skipped", reason: null })).toBe(
        "Did not run 12:34 · nothing was filed",
      );
    });

    /** @scenario "The dropdown says how the last run ended" */
    it("says why a run recorded with the retired template_board reason did not run", () => {
      expect(words({ outcome: "skipped", reason: "template_board" })).toBe(
        "Did not run 12:34 · Langy could not read From LangWatch boards then",
      );
    });
  });

  describe("when a run filed what it found wrong with the board, then failed or was skipped", () => {
    /** @scenario "A run that filed a board problem never says nothing was filed" */
    it("says how many it filed on the board's line and to the person who asked for it", () => {
      const failed = { outcome: "failed", reason: "timeout", filedCount: 2 } as const;
      const skipped = { outcome: "skipped", reason: "langy_off", filedCount: 1 } as const;

      expect(words(failed)).toBe("Timed out 12:34 · filed 2 new, the next run tries again");
      expect(words(skipped)).toBe(
        "Ended 12:34 · Langy is not available to you in this project; filed 1 new",
      );
      expect(requestedRunEndWords(lastRun(failed))).toBe(
        "The run timed out. Filed 2 new; the next run tries again.",
      );
      expect(requestedRunEndWords(lastRun(skipped))).toBe(
        "The run ended: Langy is not available to you in this project; filed 1 new.",
      );
    });

    /** @scenario "A run that filed a board problem never says nothing was filed" */
    it("says the run failed as Langy was too busy, and how many it filed", () => {
      const tooBusy = { outcome: "failed", reason: "rate_limited", filedCount: 2 } as const;

      expect(words(tooBusy)).toBe(
        "Failed 12:34 · Langy was too busy to take the run; filed 2 new, the next run tries again",
      );
      expect(requestedRunEndWords(lastRun(tooBusy))).toBe(
        "The run failed: Langy was too busy to take it. Filed 2 new; the next run tries again.",
      );
    });
  });

  describe("when what the run filed is not known", () => {
    const unknown = { filedCount: null } as const;

    /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
    it.each([
      [{ outcome: "failed", reason: "timeout" }, "Timed out 12:34 · the next run tries again"],
      [
        { outcome: "failed", reason: "error" },
        "Failed 12:34 · the run hit an error; the next run tries again",
      ],
      [
        { outcome: "skipped", reason: "langy_off" },
        "Ended 12:34 · Langy is not available to you in this project",
      ],
      [{ outcome: "skipped", reason: null }, "Ended 12:34 · it did not finish"],
      [{ outcome: "nothing", reason: null }, "Ran 12:34"],
      [{ outcome: "nothing", reason: null, renewedCount: 1 }, "Ran 12:34 · seen again 1"],
    ] satisfies [Partial<InsightLastRun>, string][])(
      "says of %o only what is sure on the board's line",
      (ended, said) => {
        expect(words({ ...ended, ...unknown })).toBe(said);
      },
    );

    /** @scenario "A run whose filed cards cannot be read makes no claim about their number" */
    it.each([
      [{ outcome: "failed", reason: "timeout" }, "The run timed out. The next run tries again."],
      [
        { outcome: "skipped", reason: "langy_off" },
        "The run ended: Langy is not available to you in this project.",
      ],
      [{ outcome: "nothing", reason: null }, "The run ended."],
    ] satisfies [Partial<InsightLastRun>, string][])(
      "says of %o only what is sure to the person who asked for it",
      (ended, said) => {
        expect(requestedRunEndWords(lastRun({ ...ended, ...unknown }))).toBe(said);
      },
    );
  });

  describe("when the last run was on an earlier day", () => {
    /** @scenario "The dropdown says how the last run ended" */
    it("names the day in place of the time", () => {
      expect(words({ outcome: "filed", filedCount: 1, at: NOW - 2 * DAY_MS })).toBe(
        "Ran Jul 7 · filed 1 new",
      );
    });
  });
});

describe("given a daily run the system turned off", () => {
  describe("when the reason is one the contract lists", () => {
    /** @scenario "Each reason the system turns a daily run off for has its own words" */
    it("reads as one plain sentence of its own, and skipped_days names the 7 days", () => {
      const said = INSIGHT_SCHEDULE_OFF_REASONS.map((reason) => OFF_REASON_WORDS[reason]);

      expect(new Set(said).size).toBe(INSIGHT_SCHEDULE_OFF_REASONS.length);
      for (const sentence of said) expect(sentence).toMatch(/^Turned off .+\.$/);
      expect(OFF_REASON_WORDS.skipped_days).toBe(
        "Turned off after 7 days in a row without a run. Turn it on to try again.",
      );
    });
  });
});

describe("given a member chose Run now, and the server answered request-1", () => {
  const EARLIER = NOW - DAY_MS;
  const REQUESTED_AT = NOW;
  const BEFORE_REQUEST = NOW - 60_000;
  const REQUEST = "request-1";
  const setting = (overrides: Partial<InsightDailyRunSetting>): InsightDailyRunSetting => ({
    state: "on",
    settings: { hour: 9, timezone: AMSTERDAM, maxInsights: 3 },
    lastRun: lastRun({ at: EARLIER }),
    offReason: null,
    runInFlight: null,
    ...overrides,
  });
  const awaited = (read: InsightDailyRunSetting) =>
    requestedRunOf({ setting: read, requestId: REQUEST, requestedAt: REQUESTED_AT });

  describe("when the read shows its run in flight", () => {
    it("follows that run to its conversation, also one that started before the request", () => {
      const running = setting({
        runInFlight: {
          runId: REQUEST,
          conversationId: "conversation-7",
          startedAt: BEFORE_REQUEST,
        },
      });

      expect(awaited(running)).toEqual({ conversationId: "conversation-7" });
    });
  });

  describe("when its run settled before a read saw it start", () => {
    it("follows the settled run to its conversation", () => {
      const run = lastRun({ at: NOW, runId: REQUEST, conversationId: "conversation-8" });

      expect(awaited(setting({ lastRun: run }))).toEqual({
        conversationId: "conversation-8",
        settled: run,
      });
    });

    it("ends the wait with no conversation for a run that never reached Langy", () => {
      const run = lastRun({ at: NOW, runId: REQUEST, outcome: "skipped", reason: "board_empty" });

      expect(awaited(setting({ lastRun: run }))).toEqual({ conversationId: null, settled: run });
    });
  });

  describe("when another run started or settled after the request, so it started none", () => {
    it("follows that run to its conversation", () => {
      const started = setting({
        runInFlight: { runId: "run-scheduled", conversationId: "conversation-6", startedAt: NOW },
      });
      const run = lastRun({
        at: NOW,
        startedAt: NOW,
        runId: "run-scheduled",
        conversationId: "conversation-6",
      });

      expect(awaited(started)).toEqual({ conversationId: "conversation-6" });
      expect(awaited(setting({ lastRun: run }))).toEqual({
        conversationId: "conversation-6",
        settled: run,
      });
    });
  });

  describe("when a lost run is settled after the request, before its own run starts", () => {
    it("keeps waiting, then follows its own run once that starts", () => {
      const lostSettled = lastRun({ at: NOW, runId: "run-lost", conversationId: null });

      expect(awaited(setting({ lastRun: lostSettled }))).toBeUndefined();
      expect(
        awaited(
          setting({
            lastRun: lostSettled,
            runInFlight: { runId: REQUEST, conversationId: "conversation-7", startedAt: NOW },
          }),
        ),
      ).toEqual({ conversationId: "conversation-7" });
    });
  });

  describe("when a run that started before the request settles in Langy after it", () => {
    /** @scenario "Run now waits past a run that started before the click and settled after it" */
    it("keeps waiting, and follows a run that started after the request", () => {
      const lateSettle = lastRun({
        at: NOW + 1_000,
        startedAt: BEFORE_REQUEST,
        runId: "run-lost",
        conversationId: "conversation-5",
      });
      const startedAfter = lastRun({
        at: NOW + 2_000,
        startedAt: NOW + 1_000,
        runId: "run-scheduled",
        conversationId: "conversation-6",
      });

      expect(awaited(setting({ lastRun: lateSettle }))).toBeUndefined();
      expect(awaited(setting({ lastRun: startedAfter }))).toEqual({
        conversationId: "conversation-6",
        settled: startedAfter,
      });
    });
  });

  describe("when another run settles in Langy after the request and the read keeps no start", () => {
    /** @scenario "Run now does not take a run whose start is not known for the one it asked for" */
    it("keeps waiting, as that run may have started before the request", () => {
      const settledBefore = lastRun({ at: BEFORE_REQUEST, conversationId: "conversation-5" });
      const settledAfter = lastRun({ at: NOW + 1_000, conversationId: "conversation-5" });

      expect(awaited(setting({ lastRun: settledBefore }))).toBeUndefined();
      expect(awaited(setting({ lastRun: settledAfter }))).toBeUndefined();
    });

    /** @scenario "Run now does not take a run whose start is not known for the one it asked for" */
    it("still follows a settled run with the request's own id", () => {
      const own = lastRun({ at: NOW + 1_000, runId: REQUEST, conversationId: "conversation-8" });

      expect(awaited(setting({ lastRun: own }))).toEqual({
        conversationId: "conversation-8",
        settled: own,
      });
    });
  });

  describe("when a scheduled run settled before the request and before the first read", () => {
    it("keeps waiting, then follows its own run once that starts", () => {
      const scheduledSettled = lastRun({
        at: BEFORE_REQUEST,
        runId: "run-scheduled",
        conversationId: "conversation-6",
      });
      const raced = setting({ lastRun: scheduledSettled });
      const ownStarted = setting({
        lastRun: scheduledSettled,
        runInFlight: { runId: REQUEST, conversationId: "conversation-7", startedAt: NOW },
      });

      expect(awaited(raced)).toBeUndefined();
      expect(awaited(ownStarted)).toEqual({ conversationId: "conversation-7" });
    });

    it("does not take another run that started before the request for its own", () => {
      const other = setting({
        runInFlight: {
          runId: "run-scheduled",
          conversationId: "conversation-6",
          startedAt: BEFORE_REQUEST,
        },
      });

      expect(awaited(other)).toBeUndefined();
    });
  });

  describe("when the read shows neither its run in flight nor settled", () => {
    it("keeps waiting, with or without a run before", () => {
      expect(awaited(setting({}))).toBeUndefined();
      expect(awaited(setting({ lastRun: null }))).toBeUndefined();
    });
  });

  describe("when the deadline fired its read and the verdict is owed", () => {
    // The deadline on the server's clock, whatever the browser's says.
    const OWED_SINCE = REQUESTED_AT + INSIGHT_DAILY_RUN_EXPIRY_MS;
    const atDeadline = (read: InsightDailyRunSetting) =>
      deadlineReadOf({
        setting: read,
        requestId: REQUEST,
        requestedAt: REQUESTED_AT,
      });

    it("follows its own run by id, however late it started", () => {
      const own = setting({
        runInFlight: {
          runId: REQUEST,
          conversationId: "conversation-7",
          startedAt: OWED_SINCE + 1_000,
        },
      });

      expect(atDeadline(own)).toEqual({ kind: "run", run: { conversationId: "conversation-7" } });
    });

    it("follows a run that started before the deadline", () => {
      const started = setting({
        runInFlight: {
          runId: "run-scheduled",
          conversationId: "conversation-6",
          startedAt: OWED_SINCE - 1_000,
        },
      });

      expect(atDeadline(started)).toEqual({
        kind: "run",
        run: { conversationId: "conversation-6" },
      });
    });

    it("follows a run that started before the deadline and settled after it", () => {
      const run = lastRun({
        at: OWED_SINCE + 1_000,
        startedAt: OWED_SINCE - 1_000,
        runId: "run-scheduled",
        conversationId: "conversation-6",
      });

      expect(atDeadline(setting({ lastRun: run }))).toEqual({
        kind: "run",
        run: { conversationId: "conversation-6", settled: run },
      });
    });

    it("says nothing of a run that started or settled after the deadline", () => {
      const started = setting({
        runInFlight: {
          runId: "run-scheduled",
          conversationId: "conversation-6",
          startedAt: OWED_SINCE + 1_000,
        },
      });
      const settled = setting({
        lastRun: lastRun({
          at: OWED_SINCE + 2_000,
          startedAt: OWED_SINCE + 1_000,
          runId: "run-scheduled",
          conversationId: "conversation-6",
        }),
      });

      expect(atDeadline(started)).toEqual({ kind: "unrelated" });
      expect(atDeadline(settled)).toEqual({ kind: "unrelated" });
    });

    it("says no run when the read shows none", () => {
      expect(atDeadline(setting({}))).toEqual({ kind: "none" });
    });

    /** @scenario "Run now does not take a run whose start is not known for the one it asked for" */
    it("says no run when the only settled run keeps no start", () => {
      const settled = setting({
        lastRun: lastRun({
          at: REQUESTED_AT + 1_000,
          runId: "run-scheduled",
          conversationId: "conversation-6",
        }),
      });

      expect(atDeadline(settled)).toEqual({ kind: "none" });
    });
  });
});
