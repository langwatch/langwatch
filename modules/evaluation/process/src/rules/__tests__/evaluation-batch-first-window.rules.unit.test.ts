/**
 * A batch evaluation created with a first window start catches up from it, however late its
 * first run, so the history written before that start and the live windows meet exactly.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  BATCH_CATCH_UP_WINDOWS,
  type BatchWindow,
  dueBatchWindows,
} from "../evaluation-batch.rules.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** A daily slot at 06:00 UTC, as a project's topic clustering minute would be. */
const SCHEDULE = { cron: "0 6 * * *", timezone: "UTC" };
const SLOT = Date.parse("2026-12-19T06:00:00.000Z");
/** The first window start the move saves for an evaluation created after `SLOT`. */
const FIRST_START = SLOT - DAY_MS;
/** The history the move writes: the 30 days before the first window, half-open. */
const HISTORY = { startMs: FIRST_START - 30 * DAY_MS, endMs: FIRST_START };

/** Every trace time from the history's start to `untilMs`: hourly, plus each boundary. */
function traceTimes({ windows, untilMs }: { windows: BatchWindow[]; untilMs: number }): number[] {
  const times = new Set<number>();
  for (let at = HISTORY.startMs; at < untilMs; at += HOUR_MS) times.add(at);
  for (const window of windows) times.add(window.startMs).add(window.endMs - 1);
  times.add(FIRST_START).add(FIRST_START - 1);
  return [...times].filter((at) => at >= HISTORY.startMs && at < untilMs);
}

/** How many of the history and the live windows read each trace time. */
function readCounts({ windows, untilMs }: { windows: BatchWindow[]; untilMs: number }) {
  const inside = (at: number, range: { startMs: number; endMs: number }) =>
    at >= range.startMs && at < range.endMs;
  return traceTimes({ windows, untilMs }).map(
    (at) => Number(inside(at, HISTORY)) + windows.filter((window) => inside(at, window)).length,
  );
}

describe("a batch evaluation's first windows", () => {
  describe("when its first run is 2 slots late", () => {
    /** @scenario "A first live run that is late still gives every trace exactly one result" */
    it("catches up every slot from the first window start, each trace read once", () => {
      const nowMs = SLOT + 2 * DAY_MS + HOUR_MS;

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs,
        lastEndMs: null,
        firstStartMs: FIRST_START,
      });

      expect(windows).toEqual([
        { startMs: FIRST_START, endMs: SLOT, owed: true },
        { startMs: SLOT, endMs: SLOT + DAY_MS, owed: true },
        { startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS, owed: true },
      ]);
      expect(new Set(readCounts({ windows, untilMs: SLOT + 2 * DAY_MS }))).toEqual(new Set([1]));
    });
  });

  describe("when the worker was down for longer than the catch-up keeps", () => {
    /** @scenario "A first live run that is late still gives every trace exactly one result" */
    it("stretches the oldest kept window back to the first window start", () => {
      const nowMs = SLOT + 10 * DAY_MS + HOUR_MS;

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs,
        lastEndMs: null,
        firstStartMs: FIRST_START,
      });

      expect(windows).toHaveLength(BATCH_CATCH_UP_WINDOWS);
      expect(windows[0]?.startMs).toBe(FIRST_START);
      expect(windows.at(-1)?.endMs).toBe(SLOT + 10 * DAY_MS);
      expect(new Set(readCounts({ windows, untilMs: SLOT + 10 * DAY_MS }))).toEqual(new Set([1]));
    });
  });

  describe("when the first run is on time", () => {
    /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
    it("runs the one window that starts where the history ends, a trace on the edge in it", () => {
      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + 60_000,
        lastEndMs: null,
        firstStartMs: FIRST_START,
      });

      expect(windows).toEqual([{ startMs: FIRST_START, endMs: SLOT, owed: true }]);
      expect(new Set(readCounts({ windows, untilMs: SLOT }))).toEqual(new Set([1]));
    });
  });

  describe("given a window already ran", () => {
    it("goes on from the last window, ignoring the first window start", () => {
      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + DAY_MS + HOUR_MS,
        lastEndMs: SLOT,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: false },
      });

      expect(windows).toEqual([{ startMs: SLOT, endMs: SLOT + DAY_MS }]);
    });

    /** @scenario "A first live run that is late still gives every trace exactly one result" */
    it("catches up 2 slots missed while the worker was down, back to back", () => {
      const ran = [{ startMs: FIRST_START, endMs: SLOT }];

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + 2 * DAY_MS + HOUR_MS,
        lastEndMs: SLOT,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: false },
      });

      expect(windows).toEqual([
        { startMs: SLOT, endMs: SLOT + DAY_MS },
        { startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS },
      ]);
      const all = [...ran, ...windows];
      expect(new Set(readCounts({ windows: all, untilMs: SLOT + 2 * DAY_MS }))).toEqual(
        new Set([1]),
      );
    });
  });

  describe("when a crash left the first window failed", () => {
    /** @scenario "A first window a crash left failed is read again" */
    it("owes the first window again, and goes on after the later ones", () => {
      const ran = [{ startMs: SLOT, endMs: SLOT + DAY_MS }];

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + DAY_MS + HOUR_MS,
        lastEndMs: SLOT + DAY_MS,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: true },
      });

      expect(windows).toEqual([{ startMs: FIRST_START, endMs: SLOT, owed: true }]);
      expect(
        new Set(readCounts({ windows: [...ran, ...windows], untilMs: SLOT + DAY_MS })),
      ).toEqual(new Set([1]));
    });

    it("owes nothing again once the first window failed for another reason", () => {
      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + HOUR_MS,
        lastEndMs: SLOT,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: false },
      });

      expect(windows).toEqual([]);
    });
  });

  describe("when a member moved the daily hour after the first window crashed", () => {
    const moved = { cron: "0 18 * * *", timezone: "UTC" };

    /** @scenario "A first window waiting for retry is recovered after the evaluation's hour changes" */
    it("owes the crashed window by its recorded bounds, then the new slots after it", () => {
      const nowMs = SLOT + DAY_MS + HOUR_MS;

      const windows = dueBatchWindows({
        schedule: moved,
        nowMs,
        lastEndMs: SLOT,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: true },
      });

      expect(windows).toEqual([
        { startMs: FIRST_START, endMs: SLOT, owed: true },
        { startMs: SLOT, endMs: SLOT + 12 * HOUR_MS },
      ]);
    });
  });

  describe("when a member moved the daily hour before an older release's earliest window", () => {
    /** @scenario "Time before a later earliest window is caught up after the evaluation's hour changes" */
    it("closes the owed time at the earliest window's start, each trace read once", () => {
      const moved = { cron: "0 18 * * *", timezone: "UTC" };
      const ran = [{ startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS }];

      const windows = dueBatchWindows({
        schedule: moved,
        nowMs: SLOT + 2 * DAY_MS + HOUR_MS,
        lastEndMs: SLOT + 2 * DAY_MS,
        firstStartMs: FIRST_START,
        first: { startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS, crashed: false },
      });

      const owed = windows.filter((window) => window.owed);
      expect(owed.at(-1)?.endMs).toBe(SLOT + DAY_MS);
      expect(
        new Set(readCounts({ windows: [...ran, ...owed], untilMs: SLOT + 2 * DAY_MS })),
      ).toEqual(new Set([1]));
    });
  });

  describe("when an older release recorded later windows after a rollback", () => {
    /** @scenario "After a rollback and re-upgrade the time before the earliest window is caught up" */
    it("catches up from the first window start to the earliest window, each trace read once", () => {
      const ran = [
        { startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS },
        { startMs: SLOT + 2 * DAY_MS, endMs: SLOT + 3 * DAY_MS },
      ];

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + 3 * DAY_MS + HOUR_MS,
        lastEndMs: SLOT + 3 * DAY_MS,
        firstStartMs: FIRST_START,
        first: { startMs: SLOT + DAY_MS, endMs: SLOT + 2 * DAY_MS, crashed: false },
      });

      expect(windows).toEqual([
        { startMs: FIRST_START, endMs: SLOT, owed: true },
        { startMs: SLOT, endMs: SLOT + DAY_MS, owed: true },
      ]);
      expect(
        new Set(readCounts({ windows: [...ran, ...windows], untilMs: SLOT + 3 * DAY_MS })),
      ).toEqual(new Set([1]));
    });

    it("keeps the catch-up inside its limit, the oldest window reaching back to the start", () => {
      const earliest = SLOT + 20 * DAY_MS;

      const windows = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: earliest + HOUR_MS,
        lastEndMs: earliest + DAY_MS,
        firstStartMs: FIRST_START,
        first: { startMs: earliest, endMs: earliest + DAY_MS, crashed: false },
      });

      expect(windows).toHaveLength(BATCH_CATCH_UP_WINDOWS);
      expect(windows[0]?.startMs).toBe(FIRST_START);
      expect(windows.at(-1)?.endMs).toBe(earliest);
    });
  });

  describe("when a member moved the daily hour between two runs", () => {
    const moved = { cron: "0 18 * * *", timezone: "UTC" };
    const nowMs = SLOT + 12 * HOUR_MS + HOUR_MS;

    /** @scenario "Moving the hour of a batch evaluation reads no trace twice" */
    it("starts the next window where the last one ended", () => {
      const ran = [{ startMs: SLOT - DAY_MS, endMs: SLOT }];

      const windows = dueBatchWindows({ schedule: moved, nowMs, lastEndMs: SLOT });

      expect(windows).toEqual([{ startMs: SLOT, endMs: SLOT + 12 * HOUR_MS }]);
      const read = traceTimes({ windows, untilMs: SLOT + 12 * HOUR_MS }).filter(
        (at) => at >= SLOT - DAY_MS,
      );
      for (const at of read) {
        const readers = [...ran, ...windows].filter((w) => at >= w.startMs && at < w.endMs);
        expect(readers).toHaveLength(1);
      }
    });

    /** @scenario "Moving the hour of a batch evaluation reads no trace twice" */
    it("keeps the whole length of a window that names its days", () => {
      const windows = dueBatchWindows({
        schedule: { ...moved, windowDays: 7 },
        nowMs,
        lastEndMs: SLOT,
      });

      expect(windows).toEqual([
        { startMs: SLOT + 12 * HOUR_MS - 7 * DAY_MS, endMs: SLOT + 12 * HOUR_MS },
      ]);
    });
  });

  describe("when no slot has passed since the first window start", () => {
    /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
    it("owes no window until one ends after that start", () => {
      const firstStartMs = SLOT + HOUR_MS;

      const early = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + 2 * HOUR_MS,
        lastEndMs: null,
        firstStartMs,
      });
      const next = dueBatchWindows({
        schedule: SCHEDULE,
        nowMs: SLOT + DAY_MS,
        lastEndMs: null,
        firstStartMs,
      });

      expect(early).toEqual([]);
      expect(next).toEqual([{ startMs: firstStartMs, endMs: SLOT + DAY_MS, owed: true }]);
    });
  });

  describe("when the schedule reads a rolling window of days", () => {
    /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
    it("never reads before the first window start", () => {
      const rolling = { ...SCHEDULE, windowDays: 3 };

      const windows = dueBatchWindows({
        schedule: rolling,
        nowMs: SLOT + DAY_MS + HOUR_MS,
        lastEndMs: SLOT,
        firstStartMs: FIRST_START,
        first: { startMs: FIRST_START, endMs: SLOT, crashed: false },
      });

      expect(windows.every((window) => window.startMs >= FIRST_START)).toBe(true);
    });
  });

  describe("when a member changed the schedule before the first run", () => {
    /** @scenario "The backfill and the live windows meet whenever the evaluation was created" */
    it("still starts the first window where the history ends", () => {
      const hourly = { cron: "0 * * * *", timezone: "UTC" };
      const nowMs = SLOT + 30 * 60_000;

      const windows = dueBatchWindows({
        schedule: hourly,
        nowMs,
        lastEndMs: null,
        firstStartMs: FIRST_START,
      });

      expect(windows[0]?.startMs).toBe(FIRST_START);
      expect(new Set(readCounts({ windows, untilMs: windows.at(-1)!.endMs }))).toEqual(
        new Set([1]),
      );
    });
  });
});
