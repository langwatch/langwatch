/**
 * How the editor opens evaluations set up before it, and what it says a save would change.
 * @see modules/monitor/specs/online-evaluation-editor-older-evaluations.feature
 */
import { MONITOR_MOVED_CONVERSATION_QUERY, MONITOR_MOVED_QUERY } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import {
  editReadingOf,
  sharedEvaluatorNoteOf,
  type SavedMonitor,
} from "../online-evaluation-edit.ts";

const END_BY_TIME =
  "Once you save here, a conversation ends at its latest trace by time, not at the last one received. An end that arrives a few minutes late is not judged.";
const CONDITIONS = [{ field: "metadata.labels", rule: "contains", value: "vip" }];

function originOf(
  overrides: Partial<Omit<SavedMonitor, "preconditions">> & { preconditions?: unknown },
) {
  const monitor = {
    id: "monitor_1",
    name: "Polite",
    checkType: "code/evaluator_1",
    query: null,
    matchPlan: null,
    endRule: null,
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: { id: "evaluator_1", name: "Polite", type: "code", config: { code: "x = 1" } },
    preconditions: CONDITIONS,
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    schedule: null,
    threadIdleTimeout: null,
    mappings: null,
    parameters: {},
    ...overrides,
  } as SavedMonitor;
  const reading = editReadingOf(monitor);
  if (reading.kind !== "editable") throw new Error(reading.reason);
  return reading.edit.origin;
}

describe("editReadingOf an evaluation without a query", () => {
  /** @scenario "An evaluation without a query opens on the query of its level" */
  it.each([
    { level: "trace", threadIdleTimeout: null, query: MONITOR_MOVED_QUERY, notes: [] },
    {
      level: "thread",
      threadIdleTimeout: 300,
      query: MONITOR_MOVED_CONVERSATION_QUERY,
      notes: [END_BY_TIME],
    },
  ])("opens a $level one on every item, with its conditions and mappings", (one) => {
    const { query, notes, ...saved } = one;
    const origin = originOf(saved);
    expect(origin.monitor).toMatchObject({ query, preconditionsAfterQuery: true });
    expect(origin.preconditions).toEqual(CONDITIONS);
    expect(origin.hasOwnInputs).toBe(true);
    expect(origin.notes).toEqual(notes);
  });

  /** @scenario "An idle time in whole minutes becomes the quiet minutes" */
  it("ends a conversation after the quiet minutes it waited", () => {
    const origin = originOf({ level: "thread", threadIdleTimeout: 300 });
    expect(origin.monitor.endRule).toMatchObject({ quietMinutes: 5 });
    expect(origin.notes).toEqual([END_BY_TIME]);
  });

  /** @scenario "A sampled conversation evaluation says a save samples it another way" */
  it("says other conversations are judged when only some of them are", () => {
    const sampled = originOf({ level: "thread", threadIdleTimeout: 300, sample: 0.2 });
    expect(sampled.notes).toEqual([
      END_BY_TIME,
      "Once you save here, the sample is taken by conversation, not by trace, so other conversations are judged than today.",
    ]);
    expect(originOf({ level: "trace", sample: 0.2 }).notes).toEqual([]);
  });

  /** @scenario "An idle time the editor cannot hold is rounded up and said" */
  it("rounds up to a minute and down to a week, and says so", () => {
    const short = originOf({ level: "thread", threadIdleTimeout: 90 });
    expect(short.monitor.endRule).toMatchObject({ quietMinutes: 2 });
    expect(short.notes).toEqual([
      "Today it judges a conversation after 90 seconds without a new trace. Once you save here, it waits 2 minutes, as this editor counts whole minutes up to a week.",
      END_BY_TIME,
    ]);
    const long = originOf({ level: "thread", threadIdleTimeout: 1_000_000 });
    expect(long.monitor.endRule).toMatchObject({ quietMinutes: 10_080 });
    expect(long.notes[0]).toContain("after 1,000,000 seconds");
    expect(long.notes[0]).toContain("it waits 10,080 minutes");
  });

  /** @scenario "Conditions that cannot be read are said to be removed by a save" */
  it("opens unreadable conditions as none and says a save removes them", () => {
    for (const query of [null, "SELECT TraceId FROM traces"]) {
      const origin = originOf({ query, preconditions: "input contains x" });
      expect(origin.preconditions).toEqual([]);
      expect(origin.notes).toEqual([
        "Its saved conditions could not be read. Saving here removes them, so it judges everything What to evaluate matches.",
      ]);
    }
  });
});

describe("editReadingOf an evaluation only code runs", () => {
  /** @scenario "An evaluation that runs only when code calls it opens in the form" */
  it("opens it to judge what arrives and says so first", () => {
    const origin = originOf({ executionMode: "MANUALLY" });
    expect(origin.monitor).toMatchObject({
      executionMode: "ON_MESSAGE",
      query: MONITOR_MOVED_QUERY,
    });
    expect(origin.notes).toEqual([
      "Today it runs only when your code calls it. Once you save here, it judges what What to evaluate matches as it arrives.",
    ]);
  });
});

describe("sharedEvaluatorNoteOf", () => {
  /** @scenario "Changing a shared evaluator names the evaluations that run it" */
  it("names three at most and counts the rest", () => {
    expect(sharedEvaluatorNoteOf([])).toBeUndefined();
    expect(sharedEvaluatorNoteOf(["A", "B", "C", "D", "E"])).toContain("A, B, C and 2 more.");
  });
});

describe("editReadingOf an evaluation without its evaluator", () => {
  /** @scenario "An evaluation without its evaluator can still be edited" */
  it("leaves How to judge to pick when the evaluator was deleted or cannot be read", () => {
    const deleted = originOf({ evaluator: null });
    expect(deleted).toMatchObject({ evaluatorId: undefined, judge: { engine: null } });
    expect(deleted.notes).toEqual(["Its evaluator was deleted. Pick how to judge to save it."]);

    const unread = originOf({
      evaluatorId: null,
      evaluator: null,
      checkType: "ragas/faithfulness",
    });
    expect(unread.judge.engine).toBeNull();
    expect(unread.notes).toEqual([
      "It runs ragas/faithfulness without a saved evaluator. Pick how to judge to save it.",
    ]);
  });

  /** @scenario "An old evaluation that still names a retired evaluator offers a replacement" */
  it("names a retired evaluator and leaves How to judge to pick", () => {
    const retired = originOf({
      evaluatorId: null,
      evaluator: null,
      checkType: "legacy/ragas_faithfulness",
    });
    expect(retired.judge.engine).toBeNull();
    expect(retired.notes).toEqual([
      "It runs legacy/ragas_faithfulness without a saved evaluator. Pick how to judge to save it.",
    ]);
  });

  /** @scenario "An evaluation without its evaluator can still be edited" */
  it("shows the judge of one set up before evaluators were saved", () => {
    const origin = originOf({
      evaluatorId: null,
      evaluator: null,
      checkType: "langevals/llm_boolean",
      parameters: { model: "openai/gpt-5", prompt: "Is it polite?" },
    });
    expect(origin.judge).toMatchObject({ engine: "llm_judge", prompt: "Is it polite?" });
    expect(origin.evaluatorId).toBeUndefined();
    expect(origin.notes[0]).toContain("Saving here creates one.");
  });
});
