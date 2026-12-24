/** @see modules/monitor/specs/online-evaluation-backfill-screens.feature */
import type {
  OnlineEvaluationBackfill,
  OnlineEvaluationBackfillPreview,
} from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import {
  amountOf,
  backfillCardOf,
  costText,
  defaultBackfillDay,
  previewNotesOf,
  resultsRefreshMsOf,
  startOfDay,
  suggestedAmountOf,
  toJudgeText,
} from "../online-evaluation-backfill-words.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12);

const preview = (
  overrides: Partial<OnlineEvaluationBackfillPreview> = {},
): OnlineEvaluationBackfillPreview => ({
  from: NOW - 30 * DAY,
  to: NOW,
  revision: "1:3",
  unit: "trace",
  storedTraces: 120_000,
  toJudge: { count: 30_000, precision: "about" },
  alreadyJudged: 0,
  mostlyJudgedByAnotherVersion: false,
  paysJudge: true,
  costPerCallUsd: 0.001,
  estimatedCostUsd: 30,
  isOverLimit: false,
  ...overrides,
});

const ended = (overrides: Partial<OnlineEvaluationBackfill>): OnlineEvaluationBackfill => ({
  id: "backfill_1",
  status: "stopped",
  stopReason: null,
  stopDetail: null,
  from: Date.UTC(2026, 10, 1),
  to: NOW,
  reachedAt: Date.UTC(2026, 10, 20),
  expected: 100,
  alreadyJudged: 0,
  sent: 60,
  judged: 55,
  skipped: 3,
  failed: 2,
  spentUsd: 0.004,
  limitUsd: 1,
  startedAt: NOW - DAY,
  finishedAt: NOW - 60_000,
  ...overrides,
});

const cardOf = (backfill: OnlineEvaluationBackfill, nowMs = NOW) =>
  backfillCardOf({ backfill, nowMs, timeZone: "UTC" });

describe("what a preview reads", () => {
  /** @scenario "A count from a sample does not read as exact" */
  it("says about for a scaled count and fewer than for a sample with few matches", () => {
    expect(toJudgeText(preview())).toBe("About 30,000 traces");
    expect(toJudgeText(preview({ toJudge: { count: 200, precision: "fewer_than" } }))).toBe(
      "Fewer than 200 of 120,000 traces",
    );
    expect(
      toJudgeText(
        preview({ unit: "conversation", toJudge: { count: 200, precision: "fewer_than" } }),
      ),
    ).toBe("Fewer than 200 conversations in 120,000 traces");
    expect(toJudgeText(preview({ toJudge: { count: 1, precision: "exact" } }))).toBe("1 trace");
  });

  it("caps the cost of a bound and names a cost below a cent", () => {
    const bound = { count: 200, precision: "fewer_than" } as const;
    expect(costText(preview({ toJudge: bound, estimatedCostUsd: 0.2 }))).toBe(
      "At most about $0.20",
    );
    expect(costText(preview({ estimatedCostUsd: 0.004 }))).toBe("Under $0.01");
  });

  it("starts the amount a fifth above the estimate, and at a cent at least", () => {
    expect(suggestedAmountOf(preview())).toBe("36.00");
    expect(suggestedAmountOf(preview({ estimatedCostUsd: 0.0001 }))).toBe("0.01");
    expect(suggestedAmountOf(preview({ estimatedCostUsd: null }))).toBe("");
  });

  it("takes only a positive number as an amount", () => {
    expect([" 2.5 ", "0", "-1", "abc", ""].map(amountOf)).toEqual([2.5, null, null, null, null]);
  });

  it("says when the range holds more than one backfill judges", () => {
    expect(previewNotesOf(preview({ isOverLimit: true }))).toEqual([
      "One backfill judges up to 100,000 traces, the newest first. Start another one after it for the rest.",
    ]);
  });
});

describe("the start day", () => {
  it("is 30 days back, from midnight in the viewer's time zone", () => {
    const timeZone = "Europe/Amsterdam";
    expect(defaultBackfillDay({ nowMs: NOW, timeZone })).toBe("2026-11-20");
    expect(startOfDay({ day: "2026-11-20", timeZone })).toBe(Date.UTC(2026, 10, 19, 23));
  });

  it("is absent while the date is not a full one", () => {
    expect(startOfDay({ day: "0202-11-20", timeZone: "UTC" })).toBeUndefined();
    expect(startOfDay({ day: "2026-02-31", timeZone: "UTC" })).toBeUndefined();
    expect(startOfDay({ day: "", timeZone: "UTC" })).toBeUndefined();
  });
});

describe("the card of a backfill that ended", () => {
  /** @scenario "A backfill that ended says why" */
  it("says why it ended, and names the budget", () => {
    const done = cardOf(ended({ status: "done" }));
    expect(done).toMatchObject({ title: "Backfilled from 1 Nov", tone: "green" });
    expect(done?.reason).toBeUndefined();

    const reasonOf = (overrides: Partial<OnlineEvaluationBackfill>) =>
      cardOf(ended(overrides))?.reason;
    expect(reasonOf({ stopReason: "user" })).toContain("It was stopped");
    expect(reasonOf({ stopReason: "amount" })).toContain("reached the amount");
    expect(reasonOf({ stopReason: "budget", stopDetail: "Judges, monthly" })).toContain(
      'The budget "Judges, monthly" is spent',
    );
    expect(reasonOf({ stopReason: "changed" })).toContain("The evaluation changed");
    expect(reasonOf({ stopReason: "not_enabled" })).toContain("turned off for this project");
    expect(reasonOf({ stopReason: "off" })).toContain("The evaluation was paused");
    expect(reasonOf({ stopReason: "errors" })).toContain("50 in a row failed");
    expect(reasonOf({ stopReason: "errors", stopDetail: "The key was rejected." })).toContain(
      "The last error: The key was rejected.",
    );
  });

  /** @scenario "The results on the page follow a backfill" */
  it("reads the results again while it runs and for three minutes after", () => {
    const refreshOf = (finishedAt: number | null) =>
      resultsRefreshMsOf({ backfill: { finishedAt }, nowMs: NOW });
    const read = [null, NOW - 150_000, NOW - 3_600_000].map(refreshOf);
    expect(read).toEqual([10_000, 10_000, false]);
    expect(resultsRefreshMsOf({ backfill: null, nowMs: NOW })).toBe(false);
  });

  it("counts what was judged, skipped and failed, and what it spent", () => {
    expect(cardOf(ended({ stopReason: "user" }))?.line).toBe(
      "55 judged · 3 skipped · 2 failed with an error · under $0.01 of $1.00 spent",
    );
  });

  it("leaves the spend out for a member who cannot see costs", () => {
    expect(cardOf(ended({ stopReason: "user", spentUsd: null, limitUsd: null }))?.line).toBe(
      "55 judged · 3 skipped · 2 failed with an error",
    );
  });

  it("goes away a week after it ended", () => {
    expect(cardOf(ended({ stopReason: "user" }), NOW + 8 * DAY)).toBeNull();
  });
});
