/**
 * What an evaluator reads on its own page, from its prompt, its messages or its code.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorIssuesOf, variablesReadBy } from "../evaluator-variables.ts";
import { DEFAULT_JUDGE, type JudgeDraft } from "../online-evaluation-judge.ts";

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

  it("asks code that takes nothing for a variable to read", () => {
    const judge: JudgeDraft = {
      ...DEFAULT_JUDGE,
      engine: "code",
      code: "class Code:\n    def __call__(self):\n        return {}\n",
    };
    expect(evaluatorIssuesOf({ judge, variables: variablesReadBy({ judge }) })).toEqual([
      { field: "code", message: "Give __call__ at least one variable to read." },
    ]);
  });
});
