/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import { describe, expect, it } from "vitest";

import {
  BATCH_CATCH_UP_WINDOWS,
  BATCH_TALLY_TTL_MS,
  batchCountsOf,
  batchCountsOfRuns,
  batchItemOutcomeOf,
  batchWindowEndingAt,
  batchWindowStatusOf,
  dueBatchWindows,
} from "../evaluation-batch.rules.ts";
import { DAILY_CAP_SKIP } from "../evaluation-daily-cap.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_UTC = { cron: "0 0 * * *", timezone: "UTC" };
const iso = (ms: number) => new Date(ms).toISOString();

describe("batch windows", () => {
  /** @scenario "A window is the time between two slots of the schedule" */
  it("runs from the previous slot to the slot that passed, in the schedule's time zone", () => {
    const amsterdam = { cron: "0 0 * * *", timezone: "Europe/Amsterdam" };
    const slot = Date.parse("2026-12-17T23:00:00.000Z");

    const window = batchWindowEndingAt({ schedule: amsterdam, endMs: slot });

    expect(iso(window.startMs)).toBe("2026-12-16T23:00:00.000Z");
    expect(iso(window.endMs)).toBe("2026-12-17T23:00:00.000Z");
    const weekly = batchWindowEndingAt({
      schedule: { cron: "0 0 * * 1", timezone: "UTC" },
      endMs: Date.parse("2026-12-14T00:00:00.000Z"),
    });
    expect(weekly.endMs - weekly.startMs).toBe(7 * DAY_MS);
  });

  it("goes back windowDays from the slot when the schedule names them", () => {
    const end = Date.parse("2026-12-18T00:00:00.000Z");

    const window = batchWindowEndingAt({ schedule: { ...DAILY_UTC, windowDays: 3 }, endMs: end });

    expect(window.endMs - window.startMs).toBe(3 * DAY_MS);
  });

  /** @scenario "A new batch evaluation runs its latest closed window at once" */
  it("runs only the latest closed window when none ran yet", () => {
    const due = dueBatchWindows({
      schedule: DAILY_UTC,
      nowMs: Date.parse("2026-12-18T15:00:00.000Z"),
      lastEndMs: null,
    });

    expect(due.map((window) => iso(window.endMs))).toEqual(["2026-12-18T00:00:00.000Z"]);
  });

  /** @scenario "The windows the clock missed run at once, oldest first, at most 7" */
  it("runs the newest seven missed windows, oldest first", () => {
    const nowMs = Date.parse("2026-12-18T15:00:00.000Z");
    const lastEndMs = Date.parse("2026-12-08T00:00:00.000Z");

    const due = dueBatchWindows({ schedule: DAILY_UTC, nowMs, lastEndMs });

    expect(due).toHaveLength(BATCH_CATCH_UP_WINDOWS);
    expect(iso(due[0]!.endMs)).toBe("2026-12-12T00:00:00.000Z");
    expect(iso(due.at(-1)!.endMs)).toBe("2026-12-18T00:00:00.000Z");
    expect(due.some((window) => iso(window.endMs) === "2026-12-11T00:00:00.000Z")).toBe(false);
  });

  /** @scenario "A window that already ran is not run again" */
  it("has nothing due before the next slot once the latest window ran", () => {
    const due = dueBatchWindows({
      schedule: DAILY_UTC,
      nowMs: Date.parse("2026-12-18T23:59:00.000Z"),
      lastEndMs: Date.parse("2026-12-18T00:00:00.000Z"),
    });

    expect(due).toEqual([]);
  });

  it("reads a window as limited only when it sent the item bound and more matched", () => {
    expect(batchWindowStatusOf({ capped: false, sent: 10_000, matched: 12_000 })).toBe("limited");
    expect(batchWindowStatusOf({ capped: false, sent: 3, matched: 3 })).toBe("judged");
    expect(batchWindowStatusOf({ capped: true, sent: 1_000, matched: 3_000 })).toBe("capped");
  });

  it("reads a run's outcome off its status and its reason code, never its text", () => {
    expect(batchItemOutcomeOf({ status: "processed", reason: null })).toBe("judged");
    expect(batchItemOutcomeOf({ status: "skipped", reason: DAILY_CAP_SKIP.reason })).toBe("capped");
    expect(batchItemOutcomeOf({ status: "skipped", reason: null })).toBe("skipped");
    expect(batchItemOutcomeOf({ status: "error", reason: null })).toBe("failed");
    expect(batchItemOutcomeOf({ status: "scheduled", reason: null })).toBe("pending");
  });
});

describe("a batch window's counts", () => {
  const run = (
    traceId: string,
    status: string,
    updatedAt: number,
    reason: string | null = null,
  ) => ({
    traceId,
    status,
    reason,
    updatedAt,
  });

  /** @scenario "A batch item judged again counts once, as its latest outcome" */
  it("counts each trace once, as its latest run, across evaluation ids", () => {
    const counts = batchCountsOfRuns([
      run("trace-1", "error", 1),
      run("trace-1", "processed", 2),
      run("trace-2", "skipped", 1, DAILY_CAP_SKIP.reason),
      run("trace-3", "skipped", 1),
    ]);

    expect(counts).toMatchObject({ judged: 1, capped: 1, skipped: 1, failed: 0 });
  });

  it("counts a run not settled yet as nothing", () => {
    expect(batchCountsOfRuns([run("trace-1", "scheduled", 1)])).toMatchObject({
      judged: 0,
      capped: 0,
      skipped: 0,
      failed: 0,
    });
  });

  /** @scenario "A window whose runs carry no window reads its tally, then its sent items" */
  it("reads the runs first, then the tally, then the sent items once the tally expired", () => {
    const window = { sent: 7, startedAtMs: 0 };
    const counts = { judged: 5, capped: 0, skipped: 1, failed: 1 };
    const tally = { judged: 4, capped: 0, skipped: 0, failed: 0 };
    const nowMs = BATCH_TALLY_TTL_MS + 1;

    expect(batchCountsOf({ window, counts, tally, nowMs })).toEqual(counts);
    expect(batchCountsOf({ window, counts: null, tally, nowMs })).toEqual(tally);
    expect(batchCountsOf({ window, counts: null, tally: null, nowMs }).judged).toBe(7);
    expect(batchCountsOf({ window, counts: null, tally: null, nowMs: 1 }).judged).toBe(0);
  });

  /** @scenario "A window whose runs carry no window reads its tally, then its sent items" */
  it("counts the expiry from the window's start, so a window that finished late reads its sent items", () => {
    const window = { sent: 7, startedAtMs: 0 };
    const nowMs = BATCH_TALLY_TTL_MS + 60_000;
    expect(batchCountsOf({ window, counts: null, tally: null, nowMs }).judged).toBe(7);
  });
});
