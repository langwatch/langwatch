import type { OnlineEvaluationBatch } from "@langwatch/evaluation-contract";
/**
 * The batch level's pure rules: the window bounds a statement prints, the schedule hint, a
 * window's status words and which saved evaluations the editor takes.
 * @see modules/monitor/specs/online-evaluation-editor-batch-level.feature
 */
import { deriveMonitorMatchPlan, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  batchStatusOf,
  batchWindowOf,
  noBatchYetOf,
  testWindowLineOf,
} from "../online-evaluation-batch-words.ts";
import {
  batchHintOf,
  batchItemOf,
  batchLimitNoteOf,
  batchPeriodOf,
  batchScheduleOf,
  batchSlotOf,
  batchBoundingOf,
  boundedForBatch,
  newBatchMinuteOf,
  scheduleOf,
  windowDaysOf,
  withSlot,
  withWindowDays,
} from "../online-evaluation-batch.ts";
import { editReadingOf, type SavedMonitor } from "../online-evaluation-edit.ts";
import {
  DEFAULT_QUERY_PARTS,
  defaultPartsFor,
  partsAcrossLevels,
  partsFromPlan,
  printStatement,
  unreadPartsFor,
  printsBack,
} from "../online-evaluation-query-words.ts";

const CONDITION = { text: "Attributes['metadata.env'] = 'prod'", kind: "attribute" as const };

function planOf(conditions: readonly string[]): MonitorMatchPlan {
  return deriveMonitorMatchPlan({
    level: "batch",
    conditions: conditions.map((text) => ({ text, expression: { kind: "column", name: text } })),
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    endRule: null,
    endConditions: [],
  });
}

describe("printStatement at batch level", () => {
  /** @scenario "A batch statement reads the period of its window" */
  it("bounds the window first, on OccurredAt over traces and LastTraceAt over conversations", () => {
    const parts = { ...DEFAULT_QUERY_PARTS, conditions: [CONDITION] };
    expect(printStatement(parts, "trace", { isBatch: true })).toBe(
      [
        "SELECT TraceId,",
        "  CapturedInput AS input,",
        "  CapturedOutput AS output",
        "FROM traces",
        "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
        "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
        "  AND Attributes['metadata.env'] = 'prod'",
      ].join("\n"),
    );
    const conversations = printStatement({ conditions: [], variables: [] }, "conversation", {
      isBatch: true,
    });
    expect(conversations).toContain("FROM conversations");
    expect(conversations).toContain(
      "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}\n  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
    );

    const parsed = partsFromPlan(
      planOf([
        "OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
        "OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
        CONDITION.text,
      ]),
    );
    expect(parsed.conditions.map((condition) => condition.text)).toEqual([CONDITION.text]);
    const statement = printStatement(parts, "trace", { isBatch: true });
    expect(printsBack({ statement, parts, level: "trace", isBatch: true })).toBe(true);
    expect(printsBack({ statement, parts, level: "trace" })).toBe(false);
  });
});

describe("partsAcrossLevels", () => {
  const unsaid = { text: "SpanCount * 2 > 9", kind: "custom" as const };
  const parts = { ...DEFAULT_QUERY_PARTS, conditions: [CONDITION, unsaid] };

  /** @scenario "Picking Batch keeps every condition when the item stays the same" */
  it("keeps every condition when only batching changes, and the bounds come first", () => {
    const kept = partsAcrossLevels({ parts, from: "trace", to: "trace" });
    expect(kept).toEqual(parts);
    expect(printStatement(kept, "trace", { isBatch: true })).toContain(
      "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}\n" +
        "  AND Attributes['metadata.env'] = 'prod'\n" +
        "  AND SpanCount * 2 > 9",
    );
  });

  /** @scenario "Picking Batch keeps every condition when the item stays the same" */
  it("leaves out what the other item cannot read when moving to conversations", () => {
    const moved = partsAcrossLevels({ parts, from: "trace", to: "conversation" });
    expect(moved.conditions.map((condition) => condition.text)).not.toContain(unsaid.text);
  });
});

describe("unreadPartsFor", () => {
  /** @scenario "A saved statement the words cannot say gains no condition when its level changes" */
  it("gives a saved evaluation the level's variables alone, and a new one its conditions too", () => {
    for (const level of ["trace", "conversation"] as const) {
      const parts = defaultPartsFor(level);
      expect(unreadPartsFor({ level, isSaved: true })).toEqual({ ...parts, conditions: [] });
      expect(unreadPartsFor({ level, isSaved: false })).toEqual(parts);
      expect(parts.conditions).toHaveLength(1);
    }
  });
});

describe("batchItemOf", () => {
  /** @scenario "A saved batch statement opens at the item its own FROM reads" */
  it("reads the statement's own FROM, never a literal, a comment or a nested query", () => {
    expect(batchItemOf("SELECT TraceId, ConversationId FROM conversations WHERE 1")).toBe(
      "conversation",
    );
    expect(batchItemOf("select TraceId, ConversationId from `conversations`")).toBe("conversation");
    expect(batchItemOf("SELECT TraceId FROM traces WHERE TraceName = 'FROM conversations'")).toBe(
      "trace",
    );
    expect(batchItemOf("SELECT TraceId FROM traces -- FROM conversations")).toBe("trace");
    expect(batchItemOf("SELECT TraceId FROM traces /* FROM conversations */")).toBe("trace");
    expect(
      batchItemOf(
        "SELECT TraceId FROM traces WHERE ConversationId IN (SELECT ConversationId FROM conversations)",
      ),
    ).toBe("trace");
    expect(batchItemOf("SELECT TraceId FROM conversations_archive")).toBe("trace");
    expect(batchItemOf('SELECT TraceId FROM "conversations"')).toBe("conversation");
    expect(batchItemOf("SELECT UserId AS `user (`, TraceId FROM conversations")).toBe(
      "conversation",
    );
    expect(batchItemOf('SELECT "from conversations" FROM traces')).toBe("trace");
    expect(batchItemOf(undefined)).toBe("trace");
  });
});

describe("batchHintOf", () => {
  /** @scenario "The period hint reads the schedule in plain words" */
  it("says when each offered period runs and over what, and a custom cron as written", () => {
    const hint = (cron: string) =>
      batchHintOf({ schedule: { cron, timezone: "UTC" }, viewerZone: "UTC" });
    expect(hint("0 * * * *")).toBe("Every hour, over the hour before.");
    expect(hint("0 16 * * *")).toBe("Every day at 16:00, over the day before.");
    expect(hint("0 9 * * 2")).toBe("Every Tuesday at 09:00, over the week before.");
    expect(
      batchHintOf({
        schedule: { cron: "0 16 * * 2", timezone: "UTC", windowDays: 14 },
        viewerZone: "UTC",
      }),
    ).toBe("Every Tuesday at 16:00, over the 14 days before.");
    expect(
      batchHintOf({
        schedule: { cron: "0 9 * * 1-5", timezone: "Europe/Amsterdam" },
        viewerZone: "UTC",
      }),
    ).toBe("On the schedule 0 9 * * 1-5 (Europe/Amsterdam), over the time since the slot before.");
  });
});

describe("a new batch's schedule", () => {
  // A Wednesday, 16:20 in UTC.
  const now = Temporal.Instant.from("2026-12-23T16:20:00Z");

  /** @scenario "A new batch runs at the hour it was set up, never all at midnight" */
  it("starts a daily batch at this hour and a weekly one on this weekday at this hour", () => {
    expect(scheduleOf({ period: "daily", minute: 0, timezone: "UTC", now }).cron).toBe(
      "0 16 * * *",
    );
    expect(scheduleOf({ period: "weekly", minute: 0, timezone: "UTC", now }).cron).toBe(
      "0 16 * * 3",
    );
    expect(scheduleOf({ period: "hourly", minute: 0, timezone: "UTC", now }).cron).toBe(
      "0 * * * *",
    );
    expect(batchScheduleOf({ stored: undefined, newMinute: 0, timezone: "UTC", now }).cron).toBe(
      "0 16 * * *",
    );
  });

  /** @scenario "The day, the hour and the window of a batch can be changed" */
  it("moves the hour, the weekday and the window, and a new period starts from now", () => {
    const daily = scheduleOf({ period: "daily", minute: 0, timezone: "UTC", now });
    expect(withSlot({ schedule: daily, slot: { hour: 9 }, newMinute: 0 }).cron).toBe("0 9 * * *");
    const weekly = withSlot({ schedule: daily, slot: { period: "weekly" }, newMinute: 0, now });
    expect(weekly.cron).toBe("0 16 * * 3");
    expect(withSlot({ schedule: weekly, slot: { weekday: 5 }, newMinute: 0 }).cron).toBe(
      "0 16 * * 5",
    );
    const longer = withWindowDays({ schedule: weekly, windowDays: 14 });
    expect(longer).toEqual({ cron: "0 16 * * 3", timezone: "UTC", windowDays: 14 });
    expect(withSlot({ schedule: longer, slot: { hour: 8 }, newMinute: 0 }).windowDays).toBe(14);
    expect(withWindowDays({ schedule: longer, windowDays: 7 })).toEqual({
      cron: "0 16 * * 3",
      timezone: "UTC",
    });
    expect(windowDaysOf(weekly)).toBe(7);
  });

  /** @scenario "A schedule off the hour keeps its minute" */
  it("says the minute and keeps it when the hour, the weekday, the window or the period moves", () => {
    const moved = { cron: "37 14 * * *", timezone: "UTC" };
    const hint = (cron: string) =>
      batchHintOf({ schedule: { cron, timezone: "UTC" }, viewerZone: "UTC" });
    expect(batchSlotOf(moved.cron)).toMatchObject({ period: "daily", hour: 14, minute: 37 });
    expect(hint(moved.cron)).toBe("Every day at 14:37, over the day before.");
    expect(hint("5 9 * * 2")).toBe("Every Tuesday at 09:05, over the week before.");
    expect(hint("37 * * * *")).toBe("Every hour at 37 minutes past, over the hour before.");
    expect(withWindowDays({ schedule: moved, windowDays: 7 }).cron).toBe("37 14 * * *");
    const slotted = (slot: Parameters<typeof withSlot>[0]["slot"]) =>
      withSlot({ schedule: moved, slot, newMinute: 12, now }).cron;
    expect(slotted({ hour: 9 })).toBe("37 9 * * *");
    expect(slotted({ period: "weekly" })).toBe("37 16 * * 3");
    expect(slotted({ period: "hourly" })).toBe("37 * * * *");
  });

  /** @scenario "New batches of different projects start at different minutes" */
  it("starts a new batch, and one moved off a custom cron, at the project's minute", () => {
    const newMinute = newBatchMinuteOf("project_a");
    expect(newMinute).toBe(newBatchMinuteOf("project_a"));
    expect(new Set(["project_a", "project_b", "project_c"].map(newBatchMinuteOf)).size).toBe(3);
    expect(batchScheduleOf({ stored: undefined, newMinute: 37, timezone: "UTC", now }).cron).toBe(
      "37 16 * * *",
    );
    const custom = { cron: "0 9 * * 1-5", timezone: "UTC" };
    expect(withSlot({ schedule: custom, slot: { period: "daily" }, newMinute: 37, now }).cron).toBe(
      "37 16 * * *",
    );
  });

  /** @scenario "The day, the hour and the window of a batch can be changed" */
  it("reads a stored cron back as its slot, and any other cron as custom", () => {
    expect(batchSlotOf("0 0 * * *")).toEqual({ period: "daily", minute: 0, hour: 0, weekday: 1 });
    expect(batchSlotOf("0 23 * * 0")).toEqual({
      period: "weekly",
      minute: 0,
      hour: 23,
      weekday: 0,
    });
    expect(batchSlotOf("0 9 * * 7")?.weekday).toBe(0);
    expect(batchPeriodOf("0 9 * * 1-5")).toBe("custom");
    for (const cron of ["60 9 * * *", "*/5 * * * *", "0,30 9 * * *", "05 9 * * *"]) {
      expect(batchPeriodOf(cron)).toBe("custom");
    }
  });
});

describe("boundedForBatch", () => {
  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("adds the window to a statement that has no WHERE", () => {
    expect(
      boundedForBatch({
        statement:
          "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS conversation\nFROM conversations",
        item: "trace",
      }),
    ).toBe(
      "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS conversation\nFROM conversations\nWHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}\n  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
    );
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("places a refusal in the sent statement back in the member's text", () => {
    const { statement, shownAt } = batchBoundingOf({
      statement: "SELECT TraceId FROM traces WHERE a = 1 ORDER BY x",
      item: "trace",
    });
    expect(statement.split("\n")[3]).toBe("  AND (a = 1)");
    expect(shownAt({ line: 4, column: 8 })).toEqual({ line: 1, column: 34 });
    expect(shownAt({ line: 5, column: 1 })).toEqual({ line: 1, column: 40 });
    expect(shownAt({ line: 2, column: 7 })).toBeUndefined();
    const bounded = printStatement(DEFAULT_QUERY_PARTS, "trace", { isBatch: true });
    expect(
      batchBoundingOf({ statement: bounded, item: "trace" }).shownAt({ line: 2, column: 3 }),
    ).toEqual({ line: 2, column: 3 });
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("does not take a selected column named like a clause for the clause", () => {
    expect(
      boundedForBatch({ statement: "SELECT TraceId, format, limit FROM traces", item: "trace" }),
    ).toMatch(/^SELECT TraceId, format, limit FROM traces\nWHERE OccurredAt >= /);
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("does not read the view from a comment that starts with #", () => {
    const statement = "# FROM conversations\nSELECT TraceId FROM traces";

    expect(batchItemOf(statement)).toBe("trace");
    expect(boundedForBatch({ statement, item: "trace" })).toContain("WHERE OccurredAt >= ");
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("bounds by the view the statement reads, whatever item the level says", () => {
    expect(
      boundedForBatch({
        statement: "SELECT TraceId, CapturedInput AS input FROM traces",
        item: "conversation",
      }),
    ).toContain("OccurredAt >= {dashboard_context_period_start:DateTime64(3)}");
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("ANDs the window before the member's own WHERE, wrapped, and keeps the clauses after it", () => {
    expect(
      boundedForBatch({
        statement: "SELECT TraceId FROM traces WHERE a = 1 OR b = 2 ORDER BY TraceId LIMIT 5;",
        item: "trace",
      }),
    ).toBe(
      "SELECT TraceId FROM traces\nWHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}\n  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}\n  AND (a = 1 OR b = 2)\nORDER BY TraceId LIMIT 5",
    );
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("leaves a bounded statement as written and ignores a WHERE inside a subquery or literal", () => {
    const printed = printStatement(DEFAULT_QUERY_PARTS, "trace", { isBatch: true });
    expect(boundedForBatch({ statement: printed, item: "trace" })).toBe(printed);
    expect(
      boundedForBatch({
        statement:
          "SELECT TraceId FROM traces -- WHERE x\nWHERE TraceId IN (SELECT TraceId FROM spans WHERE y = 'WHERE')",
        item: "trace",
      }),
    ).toBe(
      "SELECT TraceId FROM traces -- WHERE x\nWHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}\n  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}\n  AND (TraceId IN (SELECT TraceId FROM spans WHERE y = 'WHERE'))",
    );
    const halfBounded =
      "SELECT TraceId FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}";
    expect(boundedForBatch({ statement: halfBounded, item: "trace" })).toContain(
      "{dashboard_context_period_end:DateTime64(3)}",
    );
  });

  /** @scenario "A batch statement without its window bound is bounded for the member" */
  it("closes a wrapped condition that ends in a line comment on its own line", () => {
    expect(
      boundedForBatch({
        statement: "SELECT TraceId FROM traces WHERE a = 1 -- note",
        item: "trace",
      }),
    ).toContain("AND (a = 1 -- note\n)");
  });

  /** @scenario "A comment in a batch statement never swallows its closing parenthesis" */
  it.each([
    [
      "WHERE a = 'x' /* it's */ AND b = 'y' -- isn't",
      "(a = 'x' /* it's */ AND b = 'y' -- isn't\n)",
    ],
    ["WHERE a = 1; -- note", "(a = 1  -- note\n)"],
    ["WHERE a = 1 -- note;", "(a = 1 -- note;\n)"],
    ["WHERE a = '-- x;' ; ", "(a = '-- x;')"],
    ["WHERE a = 1 -- it's\nLIMIT 5;", "(a = 1 -- it's\n)\nLIMIT 5"],
  ])("closes %j", (where, closed) => {
    const sent = boundedForBatch({
      statement: `SELECT TraceId FROM traces ${where}`,
      item: "trace",
    });
    expect(sent.endsWith(`  AND ${closed}`)).toBe(true);
  });

  /** @scenario "A condition on a column named like a clause stays whole in a batch" */
  it.each([
    ["format = 'json'", ""],
    ["limit > 5 AND settings IN ('a')", ""],
    ["NOT format", ""],
    ["5 < limit AND a = 1", ""],
    ["a = 1 OR format IS NULL", "LIMIT 5"],
    ["(a = 1) AND format LIKE 'j%'", "ORDER BY format LIMIT 5"],
    ["a = 'x'", "FORMAT JSON"],
    ["a = b", "LIMIT {n:UInt8} SETTINGS max_threads = 1"],
    ["format = 'json'", "FORMAT JSON"],
  ])("wraps all of %j before %j", (condition, clauses) => {
    const sent = boundedForBatch({
      statement: `SELECT TraceId FROM traces WHERE ${condition} ${clauses}`,
      item: "trace",
    });
    expect(sent.endsWith(`  AND (${condition})${clauses ? `\n${clauses}` : ""}`)).toBe(true);
  });
});

function batch(overrides: Partial<OnlineEvaluationBatch>): OnlineEvaluationBatch {
  return {
    periodStart: Date.UTC(2026, 11, 17),
    periodEnd: Date.UTC(2026, 11, 18),
    status: "judged",
    matched: 312,
    sent: 312,
    judged: 120,
    capped: 0,
    skipped: 0,
    failed: 0,
    error: null,
    startedAt: Date.UTC(2026, 11, 18, 0, 1),
    finishedAt: Date.UTC(2026, 11, 18, 0, 5),
    ...overrides,
  };
}

describe("batchStatusOf", () => {
  /** @scenario "A batch reads its status as N of M judged" */
  it("reads judged, capped, limited, failed and judging windows", () => {
    const line = (overrides: Partial<OnlineEvaluationBatch>) =>
      batchStatusOf({ batch: batch(overrides) }).line;
    expect(line({})).toBe("120 of 312 judged");
    expect(line({ status: "capped" })).toBe("Capped, 120 of 312 judged");
    expect(line({ status: "limited", sent: 10_000, judged: 9_800, matched: 12_000 })).toBe(
      "Limited, 9,800 of 12,000 judged",
    );
    const failed = batchStatusOf({
      batch: batch({ status: "failed", error: "Took longer than an hour" }),
    });
    expect(failed).toEqual({ badge: "Failed", tone: "red", line: "Took longer than an hour" });
    expect(line({ status: "running", judged: 40 })).toBe("Judging, 40 of 312 so far");
    expect(line({ failed: 3 })).toBe("120 of 312 judged, 3 failed with an error");
    expect(line({ skipped: 28 })).toBe("120 of 312 judged, 28 skipped");
    expect(line({ status: "capped", skipped: 10, failed: 2 })).toBe(
      "Capped, 120 of 312 judged, 10 skipped, 2 failed with an error",
    );
  });

  /** @scenario "A batch whose results are no longer kept never reads as 0 judged" */
  it("says the results are gone, not that nothing was judged", () => {
    const line = (overrides: Partial<OnlineEvaluationBatch>) =>
      batchStatusOf({ batch: batch({ judged: 0, resultsGone: true, ...overrides }) }).line;
    expect(line({})).toBe("312 of 312 sent, results no longer kept");
    expect(line({ status: "capped", sent: 120 })).toBe(
      "Capped, 120 of 312 sent, results no longer kept",
    );
  });

  /** @scenario "A batch still judging without a known total reads how many it judged so far" */
  it("leaves the total out of a judging window whose total is not known", () => {
    const line = (overrides: Partial<OnlineEvaluationBatch>) =>
      batchStatusOf({ batch: batch({ status: "running", ...overrides }) }).line;
    expect(line({ judged: 317, matched: 0 })).toBe("Judging, 317 so far");
    expect(line({ judged: 317, matched: 120 })).toBe("Judging, 317 so far");
    expect(line({ judged: 317, matched: 1_200 })).toBe("Judging, 317 of 1,200 so far");
  });

  it("writes a day window with both dates and an hour window with one", () => {
    expect(batchWindowOf({ batch: batch({}), timeZone: "UTC" })).toBe(
      "17 Dec, 00:00 to 18 Dec, 00:00",
    );
    const hour = batch({
      periodStart: Date.UTC(2026, 11, 18, 13),
      periodEnd: Date.UTC(2026, 11, 18, 14),
    });
    expect(batchWindowOf({ batch: hour, timeZone: "UTC" })).toBe("18 Dec, 13:00 to 14:00");
  });

  it("says when the first batch runs, or to resume a paused one", () => {
    expect(
      noBatchYetOf({
        schedule: scheduleOf({ period: "daily", minute: 0, timezone: "UTC" }),
        isEnabled: true,
      }),
    ).toBe("No batches yet. The first batch runs within a minute, over the last full day.");
    expect(noBatchYetOf({ schedule: null, isEnabled: false })).toBe(
      "No batches yet. Resume the evaluation to run its first batch.",
    );
  });
});

describe("editReadingOf at batch level", () => {
  /** @scenario "A batch-level evaluation with a query is edited in the editor" */
  it("accepts a batch-level one with a query", () => {
    const saved = {
      id: "monitor_1",
      name: "Daily",
      checkType: "code/evaluator_1",
      query: "SELECT TraceId FROM traces",
      endRule: null,
      schedule: scheduleOf({ period: "daily", minute: 0, timezone: "UTC" }),
      level: "batch",
      executionMode: "ON_MESSAGE",
      evaluatorId: "evaluator_1",
      evaluator: { id: "evaluator_1", type: "code", config: { code: "x = 1" } },
      preconditions: [],
      mappings: null,
      sample: 1,
      dailyCapUsd: null,
      evaluatorLabel: null,
      parameters: {},
    } as SavedMonitor;
    expect(editReadingOf(saved).kind).toBe("editable");
  });
});

describe("batchLimitNoteOf", () => {
  /** @scenario "The editor says the batch limit when a window matches more than a batch judges" */
  it("says the limit when a window matches more than one batch judges", () => {
    const note = (cron: string) =>
      batchLimitNoteOf({
        schedule: { cron, timezone: "UTC" },
        matchedPerDay: 14_300,
        items: "traces",
      });
    expect(note("0 0 * * *")).toBe(
      "About 14,300 traces match each day. Each batch judges the first 10,000 and leaves the rest.",
    );
    expect(note("0 * * * *")).toBeUndefined();
    expect(note("0 0 * * 1")).toContain("About 100,100 traces match each week.");
  });
});

describe("testWindowLineOf", () => {
  /** @scenario "Test it at batch level names the window it reads" */
  it("names the latest batch at batch level and the last 7 days otherwise", () => {
    const window = { from: "2026-12-17T00:00:00Z", to: "2026-12-18T00:00:00Z" };
    expect(testWindowLineOf({ window, timeZone: "UTC" })).toBe(
      "Latest batch, 17 Dec, 00:00 to 18 Dec, 00:00, matching the filters",
    );
    expect(testWindowLineOf({ window: undefined, timeZone: "UTC" })).toBe(
      "Last 7 days, matching the filters",
    );
  });
});
