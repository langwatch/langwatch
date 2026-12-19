/** @see modules/evaluation/specs/online-evaluation-batch-level.feature */
import { describe, expect, it } from "vitest";

import {
  BATCH_CATCH_UP_WINDOWS,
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

  it("counts a daily cap skip as capped and any other skip or error as failed", () => {
    expect(batchItemOutcomeOf({ status: "processed", details: null })).toBe("judged");
    expect(batchItemOutcomeOf({ status: "skipped", details: DAILY_CAP_SKIP.details })).toBe(
      "capped",
    );
    expect(batchItemOutcomeOf({ status: "error", details: "boom" })).toBe("failed");
  });
});
