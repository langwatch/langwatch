/**
 * Exact match and Text rules read from a saved evaluator, checked, written back and turned into
 * the member's own code.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import { describe, expect, it } from "vitest";

import { codeParametersOf } from "../online-evaluation-code-names.ts";
import {
  DEFAULT_EXACT_CHECKS,
  EXACT_CHECK_VARIABLES,
  exactCheckCodeOf,
  type ExactCheckKind,
  type TextRule,
} from "../online-evaluation-exact-checks.ts";
import {
  DEFAULT_JUDGE,
  type JudgeDraft,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
} from "../online-evaluation-judge.ts";
import { withCodeEdited, withoutOwnCode } from "../online-evaluation-own-code.ts";

const RULES: readonly TextRule[] = [
  { field: "output", rule: "not_contains", value: "as an AI" },
  { field: "input", rule: "matches_regex", value: "^Order [0-9]+" },
];

const judgeWith = (
  engine: ExactCheckKind,
  exact = DEFAULT_EXACT_CHECKS,
): JudgeDraft & { engine: ExactCheckKind } => ({
  ...DEFAULT_JUDGE,
  engine,
  exact,
});

const saved = (evaluatorType: string, settings: Record<string, unknown>) =>
  judgeOfEvaluator({ id: "saved", type: "evaluator", config: { evaluatorType, settings } });

const messagesOf = (judge: JudgeDraft, variables: readonly string[]) =>
  judgeIssuesOf({ judge, variables }).map(({ field, message }) => `${field}: ${message}`);

describe("given an exact check saved before", () => {
  /** @scenario "A saved exact match or basic evaluator opens on its check" */
  it.each([
    {
      evaluatorType: "langevals/exact_match",
      settings: { case_sensitive: true, trim_whitespace: false, remove_punctuation: false, own: 1 },
      judge: {
        engine: "exact_match",
        exact: {
          match: { ignoresCase: false, ignoresOuterSpaces: false, ignoresPunctuation: false },
        },
      },
    },
    {
      evaluatorType: "langevals/basic",
      settings: { rules: RULES, own: 1 },
      judge: { engine: "text_rules", exact: { rules: RULES } },
    },
  ])("opens $evaluatorType on its choices and writes it back unchanged", (one) => {
    const reading = saved(one.evaluatorType, one.settings);
    if (reading.kind !== "editable") throw new Error(reading.reason);
    expect(reading.judge).toMatchObject(one.judge);
    const variables = ["input", "output", "expected_output"];
    expect(judgeWriteOf({ judge: reading.judge, base: reading.base, variables })).toMatchObject({
      type: "evaluator",
      config: { evaluatorType: one.evaluatorType, settings: one.settings },
      engine: { kind: "specialised", evaluatorType: one.evaluatorType },
    });
  });

  /** @scenario "A saved exact match or basic evaluator opens on its check" */
  it("reads a setting saved empty, or not at all, as its default", () => {
    for (const settings of [{}, { case_sensitive: null, trim_whitespace: null }]) {
      const reading = saved("langevals/exact_match", settings);
      if (reading.kind !== "editable") throw new Error(reading.reason);
      expect(reading.judge.exact.match).toEqual(DEFAULT_EXACT_CHECKS.match);
    }
  });

  /** @scenario "A rule keeps what the form does not show" */
  it("keeps a rule's other keys, and reads the output where it names no field", () => {
    const kept = { field: "input", rule: "contains", value: "refund", note: "kept" };
    const reading = saved("langevals/basic", { rules: [kept, { rule: "contains", value: "ok" }] });
    if (reading.kind !== "editable") throw new Error(reading.reason);
    const { rules } = reading.judge.exact;
    const judge = {
      ...reading.judge,
      exact: { ...reading.judge.exact, rules: [...rules, RULES[0]!] },
    };
    const variables = ["input", "output"];
    expect(judgeWriteOf({ judge, base: reading.base, variables })).toMatchObject({
      config: {
        settings: { rules: [kept, { field: "output", rule: "contains", value: "ok" }, RULES[0]] },
      },
    });
  });

  /** @scenario "A check whose settings cannot be shown is read only" */
  it("shows a rule of an unknown kind read only", () => {
    const rules = [{ field: "output", rule: "sounds_like", value: "hello" }];
    expect(saved("langevals/basic", { rules })).toEqual({
      kind: "read_only",
      reason: "The evaluator holds settings this editor cannot show.",
    });
  });
});

describe("given a check being written", () => {
  /** @scenario "Text rules with no rule is refused" */
  it("asks for a rule once every one was removed", () => {
    const judge = judgeWith("text_rules", { ...DEFAULT_EXACT_CHECKS, rules: [] });
    expect(messagesOf(judge, ["input", "output"])).toEqual(["exact: Add at least one rule."]);
  });

  /** @scenario "A rule is asked only for the variable it reads" */
  it("asks the query only for what its rules read", () => {
    const only = (rule: TextRule) =>
      judgeWith("text_rules", { ...DEFAULT_EXACT_CHECKS, rules: [rule] });
    expect(messagesOf(only(RULES[0]!), ["output"])).toEqual([]);
    expect(messagesOf(only(RULES[1]!), ["output"])).toEqual([
      "exact: Text rules read input, which the query does not select. Add it in What to evaluate.",
    ]);
  });
});

describe("given the code of a check", () => {
  /** @scenario "Code left as it was stays the check" */
  it.each(["exact_match", "text_rules"] as const)("keeps %s when nothing changed", (check) => {
    const judge = judgeWith(check);
    const code = exactCheckCodeOf({ check, checks: judge.exact });
    expect(codeParametersOf(code)).toEqual(EXACT_CHECK_VARIABLES[check]);
    expect(withCodeEdited({ judge, code, variables: ["output"] })).toBe(judge);
  });

  /** @scenario "The member's own code takes what the query passes" */
  it("takes every variable the query passes once changed", () => {
    const judge = judgeWith("exact_match");
    const program = exactCheckCodeOf({ check: "exact_match", checks: judge.exact });
    const variables = ["input", "output", "expected_output"];
    const changed = withCodeEdited({ judge, code: `${program}# mine\n`, variables });
    expect(changed.engine).toBe("code");
    expect(codeParametersOf(changed.code)).toEqual(variables);
    expect(judgeIssuesOf({ judge: changed, variables })).toEqual([]);

    const own = program.replace("output: str, expected_output: str", "output: str, answer: str");
    expect(withCodeEdited({ judge, code: own, variables }).code).toBe(own);
  });

  /** The code of a check after its first edit, over a query that selects these variables. */
  const editedOver = (judge: JudgeDraft & { engine: ExactCheckKind }, variables: string[]) => {
    const code = `${exactCheckCodeOf({ check: judge.engine, checks: judge.exact })}# mine\n`;
    return withCodeEdited({ judge, code, variables });
  };

  /** @scenario "The member's own code asks only for what the check read" */
  it("takes only what the rules read and the query passes", () => {
    const onOutput = judgeWith("text_rules", { ...DEFAULT_EXACT_CHECKS, rules: [RULES[0]!] });
    const changed = editedOver(onOutput, ["output"]);
    expect(codeParametersOf(changed.code)).toEqual(["output"]);
    expect(judgeIssuesOf({ judge: changed, variables: ["output"] })).toEqual([]);

    const onBoth = judgeWith("text_rules", { ...DEFAULT_EXACT_CHECKS, rules: RULES });
    expect(codeParametersOf(editedOver(onBoth, ["output"]).code)).toEqual(["input", "output"]);
  });

  /** @scenario "The member's own code is not saved without what it takes" */
  it("asks the query for what the code has to be given", () => {
    const variables = ["output"];
    const changed = editedOver(judgeWith("exact_match"), variables);
    expect(messagesOf(changed, variables)).toEqual([
      "code: The code takes expected_output, which the query does not select. Add it in What to evaluate, or take it out of the code.",
    ]);
    expect(messagesOf(changed, ["output", "expected_output"])).toEqual([]);

    for (const taken of ["output: str", 'output: str, expected_output: str = ""']) {
      const code = changed.code.replace("output: str, expected_output: str", taken);
      expect(code).not.toBe(changed.code);
      expect(messagesOf({ ...changed, code }, variables)).toEqual([]);
    }
  });

  /** @scenario "A query variable never hides a name the code uses" */
  it("leaves its variables as written when the query passes a name the code uses", () => {
    const changed = editedOver(judgeWith("exact_match"), ["output", "expected_output", "answer"]);
    expect(codeParametersOf(changed.code)).toEqual(["output", "expected_output"]);
  });

  /** @scenario "Going back to the check drops the changes" */
  it("goes back to the check and to the code it took the place of", () => {
    const judge = { ...judgeWith("text_rules"), code: "class Code: pass" };
    const changed = withCodeEdited({ judge, code: "import re", variables: ["output"] });
    const again = withCodeEdited({ judge: changed, code: "import json", variables: ["output"] });
    expect(again).toMatchObject({ engine: "code", code: "import json" });
    expect(withoutOwnCode(again)).toEqual(judge);
  });
});
