/** @see modules/evaluation/specs/judge-prompt-conditions.feature */
import { describe, expect, it } from "vitest";

import { guardrailFieldsOf } from "../gateway-guardrail-engine.rules.ts";

const fieldsOf = (prompt: string) =>
  guardrailFieldsOf({
    type: "evaluator",
    config: {
      evaluatorType: "langevals/llm_boolean",
      settings: { model: "langwatch/instant-evals", prompt },
    },
    engine: { kind: "decision", resultType: "pass_fail" },
    workflowId: null,
    fields: [{ identifier: "input", type: "str", optional: true }],
  });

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
