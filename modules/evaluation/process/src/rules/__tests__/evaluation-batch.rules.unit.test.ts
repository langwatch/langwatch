/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import { describe, expect, it } from "vitest";

import {
  BATCH_CATCH_UP_WINDOWS,
  batchCountsOfRuns,
  batchItemOutcomeOf,
  batchWindowEndingAt,
  batchWindowStatusOf,
  dueBatchWindows,
  isLastBatchSlotOfDay,
} from "../evaluation-batch.rules.ts";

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
    expect(batchItemOutcomeOf({ status: "skipped", reason: "daily_cap_reached" })).toBe("capped");
    expect(batchItemOutcomeOf({ status: "skipped", reason: null })).toBe("skipped");
    expect(batchItemOutcomeOf({ status: "error", reason: null })).toBe("failed");
    expect(batchItemOutcomeOf({ status: "scheduled", reason: null })).toBe("pending");
  });
});

describe("the last slot of a day", () => {
  const isLastAt = (cron: string, now: string, timezone = "UTC") =>
    isLastBatchSlotOfDay({ schedule: { cron, timezone }, nowMs: Date.parse(now) });

  /** @scenario "Refused late traces are sent in the last run of the day" */
  it.each([
    ["an hourly schedule's first slot", "0 * * * *", "2026-12-19T00:00:20Z", false],
    ["an hourly schedule's slot before the last", "0 * * * *", "2026-12-19T22:00:20Z", false],
    ["an hourly schedule's last slot", "0 * * * *", "2026-12-19T23:00:20Z", true],
    ["a last slot that runs after midnight", "30 11,23 * * *", "2026-12-20T00:10:00Z", true],
    ["a daily schedule's slot", "0 0 * * *", "2026-12-19T00:00:20Z", true],
    ["a daily slot that runs after midnight", "59 23 * * *", "2026-12-20T00:00:10Z", true],
    ["a weekly schedule's slot", "0 9 * * 1", "2026-12-21T09:00:20Z", true],
  ])("tells %s", (_name, cron, now, expected) => {
    expect(isLastAt(cron, now)).toBe(expected);
  });

  /** @scenario "Refused late traces are sent in the last run of the day" */
  it("goes by the UTC day, whatever the schedule's time zone", () => {
    const tokyo = "Asia/Tokyo";

    expect(isLastAt("0 * * * *", "2026-12-19T23:00:20Z", tokyo)).toBe(true);
    expect(isLastAt("0 * * * *", "2026-12-19T14:00:20Z", tokyo)).toBe(false);
  });
});

describe("a batch window's counts", () => {
  const run = (item: string, status: string, updatedAt: number, reason: string | null = null) => ({
    item,
    status,
    reason,
    updatedAt,
  });

  /** @scenario "A batch item judged again counts once, as its latest outcome" */
  it("counts each trace once, as its latest run, across evaluation ids", () => {
    const counts = batchCountsOfRuns([
      run("trace-1", "error", 1),
      run("trace-1", "processed", 2),
      run("trace-2", "skipped", 1, "daily_cap_reached"),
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
});
