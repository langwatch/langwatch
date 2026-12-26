/**
 * The conversation level's pure rules: the statement it prints, the conditions it says in words,
 * the fields each level offers, a level change, the end rule, and the starter prompt and code.
 * @see modules/monitor/specs/online-evaluation-editor-conversation-level.feature
 */
import { MONITOR_MOVED_CONVERSATION_QUERY } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { editReadingOf, type SavedMonitor } from "../online-evaluation-edit.ts";
import {
  DEFAULT_END_RULE,
  endRuleDraftOf,
  endRuleIssueOf,
  endRuleIssuesOf,
  endRuleOf,
} from "../online-evaluation-end-rule.ts";
import {
  codeForVariables,
  codeOverRename,
  CONVERSATION_DEFAULT_PROMPTS,
  DEFAULT_CODE,
  DEFAULT_CONVERSATION_CODE,
  DEFAULT_JUDGE,
  isStarterCode,
  withResultType,
  type JudgeDraft,
} from "../online-evaluation-judge.ts";
import {
  conditionWords,
  type ConditionWords,
  DEFAULT_CONVERSATION_QUERY_PARTS,
  defaultPartsFor,
  isApplicationCondition,
  offeredConditionFields,
  partsForLevel,
  printCondition,
  printsBack,
  printStatement,
} from "../online-evaluation-query-words.ts";

describe("printStatement at conversation level", () => {
  /** @scenario "A conversation-level statement reads the conversations view and outputs the conversation" */
  it("selects TraceId and ConversationId, then the variables, from conversations", () => {
    const parts = {
      conditions: [{ text: "TraceCount > 2", kind: "custom" as const }],
      variables: DEFAULT_CONVERSATION_QUERY_PARTS.variables,
    };
    const statement = printStatement(parts, "conversation");
    expect(statement).toBe(
      "SELECT TraceId,\n  ConversationId,\n  conversation(ConversationId) AS conversation\nFROM conversations\nWHERE TraceCount > 2",
    );
    expect(printsBack({ statement, parts, level: "conversation" })).toBe(true);
    expect(printsBack({ statement, parts, level: "trace" })).toBe(false);
  });
});

describe("conversation conditions in words", () => {
  /** @scenario "Conditions on a conversation print back into words" */
  it.each<[ConditionWords, string]>([
    [{ field: "turns", op: ">=", value: "3" }, "TraceCount >= 3"],
    [{ field: "user", op: "=", value: "u_1" }, "UserId = 'u_1'"],
    [{ field: "customer", op: "!=", value: "acme's" }, "CustomerId != 'acme\\'s'"],
    [{ field: "label", op: "=", value: "vip" }, "has(Labels, 'vip')"],
    [{ field: "error", op: "yes", value: "" }, "HasError = 1"],
    [
      { field: "conversation_metadata", key: "client_id", op: "=", value: "A" },
      "TraceId IN (SELECT TraceId FROM traces WHERE Attributes['metadata.client_id'] = 'A')",
    ],
    [{ field: "application_conversation", op: "yes", value: "" }, "Origin IN ('', 'application')"],
  ])("prints %o as %s and reads it back", (words, text) => {
    const printed = printCondition(words);
    expect(printed.text).toBe(text);
    expect(conditionWords(printed)).toEqual(words);
  });
});

describe("offeredConditionFields", () => {
  const keys = (scope: "trace" | "conversation" | "conversation_end") =>
    offeredConditionFields({ isMicrobatchOn: true, scope }).map((field) => field.key);

  /** @scenario "Each level offers only the conditions its view can answer" */
  it("offers each level's own fields, and an end condition no attribute or evaluation", () => {
    for (const key of ["user", "customer", "label", "error", "turns"]) {
      expect(keys("trace")).not.toContain(key);
    }
    expect(keys("conversation")).toEqual([
      "conversation_metadata",
      "model",
      "turns",
      "user",
      "customer",
      "label",
      "error",
      "application_conversation",
      "custom",
    ]);
    expect(keys("trace")).toContain("application_trace");
    expect(keys("conversation_end")).not.toContain("application_trace");
    expect(keys("conversation_end")).not.toContain("conversation_ended");
    expect(keys("conversation_end")).not.toContain("evaluation");
    expect(keys("conversation_end")).toEqual(expect.arrayContaining(["metadata", "tool"]));
  });
});

describe("the live application condition of a new evaluation", () => {
  const TRACES = "Attributes['langwatch.origin'] IN ('', 'application')";
  const CONVERSATIONS = "Origin IN ('', 'application')";
  const textsAt = (level: "trace" | "conversation", texts: string[]) =>
    partsForLevel({
      parts: { ...defaultPartsFor("trace"), conditions: texts.map((text) => customOf(text)) },
      level,
    }).conditions.map((condition) => condition.text);
  const customOf = (text: string) => ({ text, kind: "custom" as const });

  /** @scenario "The condition follows the item it filters" */
  it("is written for the item of each level, and never added when it was removed", () => {
    expect(defaultPartsFor("trace").conditions.map(({ text }) => text)).toEqual([TRACES]);
    expect(defaultPartsFor("conversation").conditions.map(({ text }) => text)).toEqual([
      CONVERSATIONS,
    ]);
    expect(textsAt("conversation", [TRACES])).toEqual([CONVERSATIONS]);
    expect(textsAt("trace", [CONVERSATIONS])).toEqual([TRACES]);
    expect(textsAt("conversation", [])).toEqual([]);
  });

  it("reads back whatever its spacing and letter case", () => {
    for (const text of [
      TRACES,
      "Attributes['langwatch.origin'] in ('','application')",
      "Attributes['langwatch.origin']  IN( '', 'application' )",
    ]) {
      expect(conditionWords(customOf(text))?.field, text).toBe("application_trace");
    }
  });

  /** @scenario "A condition someone wrote on other origins stays as they wrote it" */
  it.each([
    "Attributes['langwatch.origin'] IN ('application')",
    "Attributes['langwatch.origin'] IN ('', 'application', 'evaluation')",
    "Attributes['langwatch.origin'] NOT IN ('', 'application')",
    "Attributes['langwatch.origin'] = 'simulation'",
    "Origin IN ('', 'simulation')",
  ])("does not claim another condition on the origin: %s", (text) => {
    expect(isApplicationCondition(customOf(text))).toBe(false);
  });
});

describe("partsForLevel", () => {
  /** @scenario "Changing the level keeps what the new level can read" */
  it("keeps the conditions and variables the new level offers, else its default variables", () => {
    const trace = {
      conditions: [
        { text: "has(Models, 'gpt-5')", kind: "model" as const },
        { text: "Attributes['metadata.channel'] = 'web'", kind: "attribute" as const },
      ],
      variables: [
        { name: "input", expression: "CapturedInput" },
        { name: "trace", expression: "llm_readable_trace(TraceId, 8000)" },
      ],
    };
    expect(partsForLevel({ parts: trace, level: "conversation" })).toEqual({
      conditions: [
        { text: "has(Models, 'gpt-5')", kind: "model" },
        {
          text: "TraceId IN (SELECT TraceId FROM traces WHERE Attributes['metadata.channel'] = 'web')",
          kind: "custom",
        },
      ],
      variables: [{ name: "trace", expression: "llm_readable_trace(TraceId, 8000)" }],
    });
    expect(
      partsForLevel({
        parts: { ...trace, variables: [trace.variables[0]!] },
        level: "conversation",
      }).variables,
    ).toEqual(DEFAULT_CONVERSATION_QUERY_PARTS.variables);
    const moved = partsForLevel({ parts: trace, level: "conversation" });
    expect(partsForLevel({ parts: moved, level: "trace" }).conditions).toEqual(trace.conditions);
  });
});

describe("end rule", () => {
  /** @scenario "An end rule that never ends cannot be saved" */
  it("refuses a rule with no way to end, and quiet minutes out of range", () => {
    const off = {
      onEndedAttribute: false,
      alsoEndsWhen: null,
      isQuietOn: false,
      quietMinutes: "30",
    };
    expect(endRuleIssuesOf(off).rule).toBe("Pick at least one way for a conversation to end.");
    expect(endRuleIssuesOf({ ...off, alsoEndsWhen: "TotalCost > 1" }).rule).toBeUndefined();
    expect(endRuleIssuesOf({ ...DEFAULT_END_RULE, quietMinutes: "0" }).quietMinutes).toBeDefined();
    expect(
      endRuleIssuesOf({ ...DEFAULT_END_RULE, quietMinutes: "10081" }).quietMinutes,
    ).toBeDefined();
    expect(
      endRuleIssuesOf({ ...DEFAULT_END_RULE, quietMinutes: "1.5" }).quietMinutes,
    ).toBeDefined();
    expect(endRuleIssuesOf(DEFAULT_END_RULE)).toEqual({ rule: undefined, quietMinutes: undefined });
    expect(endRuleIssueOf({ code: "end_rule_never_ends", message: "x" })).toEqual({ rule: "x" });
    expect(endRuleIssueOf({ code: "query_unknown_column", message: "y" })).toEqual({
      alsoEndsWhen: "y",
    });
  });

  /** @scenario "A stored end rule reads back into the controls" */
  it("writes back what it read, and reads none as the attribute or 30 quiet minutes", () => {
    const stored = {
      onEndedAttribute: false,
      alsoEndsWhen: "Attributes['metadata.status'] = 'closed'",
      quietMinutes: null,
    };
    expect(endRuleOf(endRuleDraftOf(stored))).toEqual(stored);
    expect(endRuleOf(endRuleDraftOf(null))).toEqual({
      onEndedAttribute: true,
      alsoEndsWhen: null,
      quietMinutes: 30,
    });
  });
});

describe("editReadingOf", () => {
  const saved = (overrides: Partial<SavedMonitor>): SavedMonitor =>
    ({
      id: "monitor_1",
      name: "Resolved",
      checkType: "code/evaluator_1",
      query: "SELECT TraceId, ConversationId FROM conversations",
      endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      level: "thread",
      executionMode: "ON_MESSAGE",
      evaluatorId: "evaluator_1",
      evaluator: { id: "evaluator_1", type: "code", config: { code: "x = 1" } },
      preconditions: [],
      mappings: null,
      sample: 1,
      dailyCapUsd: null,
      evaluatorLabel: null,
      parameters: {},
      ...overrides,
    }) as SavedMonitor;

  /** @scenario "A conversation-level evaluation with a query is edited in the editor" */
  it("accepts a conversation-level one with a query and one without", () => {
    expect(editReadingOf(saved({})).kind).toBe("editable");
    const withoutQuery = editReadingOf(saved({ query: null }));
    if (withoutQuery.kind !== "editable") throw new Error(withoutQuery.reason);
    expect(withoutQuery.edit.origin.monitor.query).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
  });
});

describe("withResultType at conversation level", () => {
  /** @scenario "A conversation's untouched prompt follows a new result type" */
  it("moves the conversation default to the new result type's, and keeps a written prompt", () => {
    const judge: JudgeDraft = {
      ...DEFAULT_JUDGE,
      engine: "llm_judge",
      prompt: CONVERSATION_DEFAULT_PROMPTS.pass_fail,
    };
    expect(withResultType(judge, "score").prompt).toBe(CONVERSATION_DEFAULT_PROMPTS.score);
    expect(withResultType(judge, "category").prompt).toBe(CONVERSATION_DEFAULT_PROMPTS.category);
    const written = { ...judge, prompt: "Was {{conversation}} kind?" };
    expect(withResultType(written, "score").prompt).toBe("Was {{conversation}} kind?");
  });
});

describe("codeForVariables", () => {
  /** @scenario "Code at conversation level starts from code that reads the conversation" */
  it("starts from code reading the conversation, and rewrites only the entry line of edited code", () => {
    const code = codeForVariables({ code: DEFAULT_CODE, variables: ["conversation"] });
    expect(code).toBe(DEFAULT_CONVERSATION_CODE);
    expect(code).not.toContain("output");
    expect(isStarterCode(code)).toBe(true);
    expect(codeForVariables({ code, variables: ["input", "output"] })).toBe(DEFAULT_CODE);

    const edited = `class Code:\n    def __call__(self, output: str = None):\n        return {"passed": bool(output)}\n`;
    expect(codeForVariables({ code: edited, variables: ["conversation"] })).toBe(
      `class Code:\n    def __call__(self, conversation: str = None):\n        return {"passed": bool(output)}\n`,
    );
  });

  /** @scenario "Starter code reads only a variable the query gives" */
  it("starts from code reading thread when thread is the only variable", () => {
    const code = codeForVariables({ code: DEFAULT_CODE, variables: ["thread"] });

    expect(code).toContain("def __call__(self, thread: str = None):");
    expect(code).toContain('passed = len((thread or "").strip()) > 0');
    expect(code).not.toContain("output");
    expect(isStarterCode(code)).toBe(true);
    expect(codeForVariables({ code, variables: ["input", "output"] })).toBe(DEFAULT_CODE);
  });

  /** @scenario "Starter code stays a starter through a rename" */
  it("reads only the new variables when output is renamed, then dropped", () => {
    const rename = { from: "output", to: "answer" };
    const code = codeOverRename({ code: DEFAULT_CODE, rename, variables: ["input", "answer"] });

    expect(isStarterCode(code)).toBe(true);
    expect(code).toContain("def __call__(self, input: str = None, answer: str = None):");
    // It still checks what the output was renamed to, not the input beside it.
    expect(code).toContain('passed = len((answer or "").strip()) > 0');
    expect(code).not.toContain("output");
    expect(codeForVariables({ code, variables: ["conversation"] })).toBe(DEFAULT_CONVERSATION_CODE);
  });

  /** @scenario "Starter code stays a starter through a rename" */
  it("renames only the variable in code the member edited", () => {
    const edited = `class Code:\n    def __call__(self, output: str = None):\n        return output\n`;
    const rename = { from: "output", to: "answer" };
    expect(codeOverRename({ code: edited, rename, variables: ["answer"] })).toBe(
      edited.replaceAll("output", "answer"),
    );
  });
});
