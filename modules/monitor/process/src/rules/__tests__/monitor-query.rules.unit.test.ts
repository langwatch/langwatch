/**
 * @vitest-environment node
 * An end rule's condition read against its description: one condition, never a statement tail.
 * @see modules/monitor/specs/monitor-query.feature
 */
import type { LangWatchQLStatementDescription } from "@langwatch/analytics-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  QUERY_ONLY_PRECONDITION,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { endConditionIssues, waitsForEditor } from "../monitor-query.rules.ts";

function describedAs(texts: string[]): LangWatchQLStatementDescription {
  return {
    valid: true,
    view: "traces",
    conditions: texts.map((text) => ({ text, expression: { kind: "other", text } })),
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  };
}

function codesFor(condition: string, texts: string[]): string[] {
  return endConditionIssues({ condition, description: describedAs(texts) }).map(
    (issue) => issue.code,
  );
}

describe("endConditionIssues", () => {
  describe("when the condition carries a GROUP BY after its WHERE", () => {
    /** @scenario "An end condition is one condition, not a statement tail" */
    it("refuses it as not a single condition", () => {
      expect(codesFor("1 = 1 GROUP BY TraceId", ["1 = 1"])).toEqual(["end_condition_not_single"]);
      expect(codesFor("(TraceId) GROUP BY (TraceId)", ["(TraceId)"])).toEqual([
        "end_condition_not_single",
      ]);
    });
  });

  describe("when the condition is an AND chain", () => {
    it("accepts it, parentheses and spacing included", () => {
      expect(
        codesFor("has(Models, 'x') AND TraceName = 'web'", [
          "has(Models, 'x')",
          "TraceName = 'web'",
        ]),
      ).toEqual([]);
      expect(codesFor(" ( a = 1 )  and b = 2 ", ["a = 1", "b = 2"])).toEqual([]);
    });
  });
});

describe("waitsForEditor", () => {
  const query = "SELECT TraceId FROM traces";
  const judge = "langevals/llm_boolean";
  const plain: Omit<Parameters<typeof waitsForEditor>[0], "query" | "level" | "checkType"> = {
    executionMode: "ON_MESSAGE",
    preconditions: [],
    dailyCapUsd: null,
    endRule: null,
    schedule: null,
  };

  /** @scenario "Without the flag the query fields are neither read nor written" */
  it("marks a monitor with a query, but not a topic clustering batch nor one without", () => {
    expect(waitsForEditor({ ...plain, query, level: "trace", checkType: judge })).toBe(true);
    expect(waitsForEditor({ ...plain, query, level: "batch", checkType: judge })).toBe(true);
    expect(
      waitsForEditor({
        ...plain,
        query,
        level: "batch",
        checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
      }),
    ).toBe(false);
    expect(waitsForEditor({ ...plain, query: null, level: "trace", checkType: judge })).toBe(false);
  });

  /** @scenario "A moved query runs as its preconditions while the editor flag is off" */
  it("never marks a query the upgrade moved, but marks one the editor saved", () => {
    const moved: Parameters<typeof waitsForEditor>[0] = {
      ...plain,
      query: MONITOR_MOVED_QUERY,
      level: "trace",
      checkType: judge,
    };

    expect(waitsForEditor(moved)).toBe(false);
    expect(
      waitsForEditor({
        ...moved,
        preconditions: [{ field: "input", rule: "contains", value: "refund" }],
      }),
    ).toBe(false);
    expect(
      waitsForEditor({
        ...moved,
        level: "thread",
        query: MONITOR_MOVED_CONVERSATION_QUERY,
        threadIdleTimeout: 1_800,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 },
      }),
    ).toBe(false);
    expect(
      waitsForEditor({ ...moved, query: "FROM traces", preconditions: [QUERY_ONLY_PRECONDITION] }),
    ).toBe(true);
    expect(waitsForEditor({ ...moved, dailyCapUsd: 5 })).toBe(true);
    expect(
      waitsForEditor({ ...moved, query: "SELECT TraceId FROM traces WHERE TotalCost > 1" }),
    ).toBe(true);
  });
});
