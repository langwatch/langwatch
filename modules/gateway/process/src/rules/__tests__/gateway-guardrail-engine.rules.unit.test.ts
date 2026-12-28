/** @see modules/evaluation/specs/judge-prompt-conditions.feature */
import { describe, expect, it } from "vitest";

import { guardrailFieldsOf, monitorGuardrailRuns } from "../gateway-guardrail-engine.rules.ts";

const decisionJudgeOf = (prompt: string): Parameters<typeof guardrailFieldsOf>[0] => ({
  type: "evaluator",
  config: {
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "langwatch/instant-evals", prompt },
  },
  engine: { kind: "decision", resultType: "pass_fail" },
  workflowId: null,
  fields: [{ identifier: "input", type: "str", optional: true }],
});
const fieldsOf = (prompt: string) => guardrailFieldsOf(decisionJudgeOf(prompt));

describe("guardrailFieldsOf", () => {
  /** @scenario "A gateway guardrail may leave out a variable a condition can do without" */
  it("requires every name but the ones a condition can do without", () => {
    const prompt =
      "{{input}} {% if topic %}{{topic}} of {{subject}}{% else %}{{summary}}{% endif %}";

    expect(fieldsOf(prompt)).toEqual([
      { name: "input", isOptional: false },
      { name: "topic", isOptional: true },
      { name: "subject", isOptional: false },
      { name: "summary", isOptional: false },
    ]);
  });
});

describe("monitorGuardrailRuns", () => {
  /** @scenario "A guardrail made on a monitor runs a prompt whose condition can do without a variable" */
  it.each([
    ["{{input}} {% if topic %}{{topic}}{% endif %}", true],
    ["{{input}} and {{output}}", true],
    ["{{input}} {{topic}}", false],
    ["{{input}} {% if topic %}{{topic}}{% else %}{{summary}}{% endif %}", false],
  ])("says for %j whether the monitor gives what it needs", (prompt, runs) => {
    const evaluator = decisionJudgeOf(prompt);

    expect(monitorGuardrailRuns({ evaluator, mappings: {} })).toBe(runs);
  });
});
