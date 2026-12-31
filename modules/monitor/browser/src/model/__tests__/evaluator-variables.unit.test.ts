import { DEFAULT_JUDGE, type JudgeDraft } from "@langwatch/monitor-contract/draft";
/**
 * What an evaluator reads on its own page, from its prompt, its messages or its code.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorIssuesOf, variablesReadBy } from "../evaluator-variables.ts";

const LLM: JudgeDraft = { ...DEFAULT_JUDGE, engine: "llm_judge", llmModel: "openai/gpt-6-luna" };
const codeOf = (parameters: string) =>
  `class Code:\n    def __call__(self, ${parameters}):\n        return {"passed": True}\n`;

describe("given an evaluator edited on its own page", () => {
  /** @scenario "The variables are the ones the judge reads" */
  it("reads each variable its prompt names, once", () => {
    const judge = { ...LLM, prompt: "Is {{answer}} about {{topic}}? {{answer}}" };
    expect(variablesReadBy({ judge })).toEqual(["answer", "topic"]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("reads the variables of every message", () => {
    const judge: JudgeDraft = {
      ...LLM,
      promptMode: "messages",
      messages: [
        { role: "system", content: "Judge by {{policy}}." },
        { role: "user", content: "{{output}}" },
      ],
    };
    expect(variablesReadBy({ judge })).toEqual(["policy", "output"]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("reads the parameters of the code, without self", () => {
    const judge: JudgeDraft = {
      ...DEFAULT_JUDGE,
      engine: "code",
      code: codeOf("output: str = None, policy: str = None"),
    };
    expect(variablesReadBy({ judge })).toEqual(["output", "policy"]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("reads the first class of code with several, as the runner does", () => {
    const helper = "\nclass Tone:\n    def __call__(self, text: str):\n        return text\n";
    const judge: JudgeDraft = {
      ...DEFAULT_JUDGE,
      engine: "code",
      code: codeOf("output: str = None") + helper,
    };
    expect(variablesReadBy({ judge })).toEqual(["output"]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("keeps the saved inputs beside the named ones of code that takes **kwargs", () => {
    const base = {
      type: "code",
      config: { inputs: ["output", "policy"].map((identifier) => ({ identifier, type: "str" })) },
    };
    const read = (parameters: string) =>
      variablesReadBy({
        judge: { ...DEFAULT_JUDGE, engine: "code", code: codeOf(parameters) },
        base,
      });
    expect(read("output: str = None, **kwargs")).toEqual(["output", "policy"]);
    expect(read("**kwargs")).toEqual(["output", "policy"]);
    expect(read("output: str = None")).toEqual(["output"]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("reads the input and the output for PII detection and a prompt that names nothing", () => {
    expect(variablesReadBy({ judge: { ...DEFAULT_JUDGE, engine: "pii" } })).toEqual([
      "input",
      "output",
    ]);
    expect(variablesReadBy({ judge: { ...LLM, prompt: "Is it polite?" } })).toEqual([
      "input",
      "output",
    ]);
  });

  /** @scenario "The variables are the ones the judge reads" */
  it("reads what each exact check compares", () => {
    const readBy = (engine: JudgeDraft["engine"]) =>
      variablesReadBy({ judge: { ...DEFAULT_JUDGE, engine } });
    expect(readBy("exact_match")).toEqual(["output", "expected_output"]);
    expect(readBy("text_rules")).toEqual(["output"]);
    const rules = (["output", "input"] as const).map((field) => ({
      field,
      rule: "contains" as const,
      value: "refund",
    }));
    const exact = { ...DEFAULT_JUDGE.exact, rules };
    expect(variablesReadBy({ judge: { ...DEFAULT_JUDGE, engine: "text_rules", exact } })).toEqual([
      "input",
      "output",
    ]);
  });

  /** @scenario "Code that takes nothing cannot be saved" */
  it("asks code that takes nothing for a variable to read, saved with inputs or not", () => {
    const judge: JudgeDraft = {
      ...DEFAULT_JUDGE,
      engine: "code",
      code: "class Code:\n    def __call__(self):\n        return {}\n",
    };
    const saved = { type: "code", config: { inputs: [{ identifier: "output", type: "str" }] } };
    for (const base of [undefined, saved]) {
      expect(evaluatorIssuesOf({ judge, variables: variablesReadBy({ judge, base }) })).toEqual([
        { field: "code", message: "Give __call__ at least one variable to read." },
      ]);
    }
    const unread = { ...judge, code: "class Code:\n    pass\n" };
    expect(variablesReadBy({ judge: unread, base: saved })).toEqual(["output"]);
  });

  /** @scenario "The editor says which condition is not closed" */
  it("names the condition its prompt opens and never closes, in the message that holds it", () => {
    const opened = "{{output}} {% if topic %}about {{topic}}";
    const issue = {
      field: "prompt",
      message:
        "The prompt opens {% if topic %} and never closes it. Add {% endif %} where it ends.",
    };
    const variables = ["output", "topic"];
    const messages = [
      { role: "system" as const, content: opened },
      { role: "user" as const, content: "{% endif %}" },
    ];

    expect(evaluatorIssuesOf({ judge: { ...LLM, prompt: opened }, variables })).toEqual([issue]);
    expect(
      evaluatorIssuesOf({ judge: { ...LLM, promptMode: "messages", messages }, variables }),
    ).toEqual([issue]);
  });

  /** @scenario "A variable a condition can do without is not missing" */
  it("saves with a condition whose variable the query does not select", () => {
    const prompt = "{{output}} {% if topic %}about {{topic}}{% else %}{{summary}}{% endif %}";
    const judge = { ...LLM, prompt };

    expect(evaluatorIssuesOf({ judge, variables: ["output", "summary"] })).toEqual([]);
    expect(evaluatorIssuesOf({ judge, variables: ["output"] })).toMatchObject([
      { field: "prompt", message: expect.stringContaining("{{summary}}") },
    ]);
  });
});
