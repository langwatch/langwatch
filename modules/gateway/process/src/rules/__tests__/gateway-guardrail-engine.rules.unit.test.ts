/** @see modules/evaluation/specs/judge-prompt-conditions.feature */
import { readRetiredEvaluator } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  guardrailEngineOf,
  guardrailFieldsOf,
  monitorGuardrailRuns,
} from "../gateway-guardrail-engine.rules.ts";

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

describe("guardrailFieldsOf a check the upgrade moved to a judge", () => {
  const movedOf = (evaluatorType: string) => {
    const read = readRetiredEvaluator({ evaluatorType, settings: {} });
    if (read.kind !== "retired") throw new Error(`${evaluatorType} is not in the table`);
    return read.judgeOn({ model: "acme/decisions", kind: "decision" }).settings.prompt;
  };

  /** @scenario "A moved check needs only the texts it needed before" */
  it.each([
    ["langevals/competitor_llm", { input: true, output: true }],
    ["azure/content_safety", { input: true, output: true }],
    ["azure/prompt_injection", { input: false, contexts: true }],
  ])("leaves out what %s did without", (evaluatorType, optional) => {
    const fields = fieldsOf(movedOf(evaluatorType));

    expect(Object.fromEntries(fields.map(({ name, isOptional }) => [name, isOptional]))).toEqual(
      optional,
    );
  });
});

describe("given an evaluator on the agent engine", () => {
  const evaluator: Parameters<typeof guardrailFieldsOf>[0] = {
    ...decisionJudgeOf("Is {{output}} true?"),
    config: {
      evaluatorType: "langwatch/agent_judge",
      settings: { model: "openai/gpt-6-luna", prompt: "Is {{output}} true?" },
    },
    engine: { kind: "agent", resultType: "pass_fail", tools: ["spans"] },
  };

  /** @scenario "The gateway refuses an agent judge as a guardrail" */
  it("refuses it as a guardrail, on its own and from a monitor", () => {
    expect(guardrailEngineOf(evaluator)).toEqual({ engineKind: "agent", refusal: "agent" });
    expect(monitorGuardrailRuns({ evaluator, mappings: {} })).toBe(false);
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
