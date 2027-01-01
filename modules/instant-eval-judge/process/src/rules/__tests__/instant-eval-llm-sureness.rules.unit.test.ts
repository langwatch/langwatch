/**
 * How sure an LLM says it is: the one extra field, where it is asked, and how it is read.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  choiceOf,
  rating,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { isUnsureAnswer } from "../instant-eval-judge-sureness.rules.ts";
import {
  instantEvalLlmJudgePromptOf,
  readInstantEvalLlmJudgeAnswer,
} from "../instant-eval-llm-judge-wire.rules.ts";
import {
  INSTANT_EVAL_LLM_SURENESS,
  instantEvalLlmSurenessOf,
  instantEvalScenarioCallWithSurenessOf,
} from "../instant-eval-llm-sureness.rules.ts";

const { field, framing } = INSTANT_EVAL_LLM_SURENESS;
const UPSET = yesNo("upset", "Is the user upset?");
const POLITE = rating("polite", "How polite is the reply?");
const TOPIC = choiceOf("topic", "Which topic is this?", ["billing", "shipping"]);

const promptOf = (question: InstantEvalQuestion, asksSureness?: boolean) =>
  instantEvalLlmJudgePromptOf({
    job: "llm_judge",
    question,
    text: "user: late again",
    ...(asksSureness === undefined ? {} : { asksSureness }),
  });

const read = (args: Record<string, unknown>, question: InstantEvalQuestion = UPSET) =>
  readInstantEvalLlmJudgeAnswer({
    wire: "openai_responses",
    question,
    body: {
      output: [{ type: "function_call", name: "evaluation", arguments: JSON.stringify(args) }],
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });

describe("the prompt of an LLM asked how sure it is", () => {
  /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
  it.each([
    [UPSET, "result"],
    [POLITE, "score"],
    [TOPIC, "label"],
  ])("asks one more number after the reasoning and the answer", (question, answer) => {
    const { system, tool } = promptOf(question, true);
    const parameters = tool.parameters as { properties: object; required: string[] };
    expect(Object.keys(parameters.properties)).toEqual(["reasoning", answer, field]);
    expect(parameters.required).toEqual(["reasoning", answer, field]);
    expect(parameters.properties).toMatchObject({ [field]: { minimum: 0, maximum: 100 } });
    expect(system.endsWith(framing)).toBe(true);
  });

  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("has no word of it when it is not asked, and the same question and text when it is", () => {
    for (const question of [UPSET, POLITE, TOPIC]) {
      const plain = promptOf(question);
      expect(JSON.stringify(plain)).not.toContain(field);
      expect(promptOf(question, false)).toEqual(plain);
      expect(promptOf(question, true).user).toBe(plain.user);
    }
  });
});

describe("the number an LLM gave", () => {
  /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
  it("is read beside the answer of every kind", () => {
    expect(read({ reasoning: "r", result: true, [field]: 80 })).toEqual({
      outcome: "value",
      value: { verdict: true },
      statedPercent: 80,
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(read({ score: 4, [field]: "65" }, POLITE)).toMatchObject({
      value: { score: 4 },
      statedPercent: 65,
    });
    expect(read({ label: "billing", [field]: 100 }, TOPIC)).toMatchObject({
      value: { label: "billing" },
      statedPercent: 100,
    });
  });

  /** @scenario "An LLM primary that does not say how sure it is escalates" */
  it.each([[undefined], [-1], [101], ["sure"], [""], [null], [true], [[90]], [{ value: 90 }]])(
    "is not read from %j, and the answer stays",
    (given) => {
      const reading = read({ reasoning: "r", result: false, [field]: given });
      expect(reading).toMatchObject({ outcome: "value", value: { verdict: false } });
      expect(reading).not.toHaveProperty("statedPercent");
    },
  );

  /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
  it.each([
    [0, 0],
    [50, 0],
    [75, 0.5],
    [90, 0.8],
    [100, 1],
  ])("of %i is a sureness of %d", (percent, sureness) => {
    expect(instantEvalLlmSurenessOf(percent)).toBeCloseTo(sureness, 10);
  });

  /** @scenario "An LLM primary that does not say how sure it is escalates" */
  it("is the least sure when there is none, so any threshold escalates it", () => {
    const sureness = instantEvalLlmSurenessOf(undefined);
    expect(sureness).toBe(0);
    expect(isUnsureAnswer({ sureness, threshold: 0.01 })).toBe(true);
  });
});

describe("a scenario judge's own call asked how sure it is", () => {
  /** @scenario "Criteria routed to an LLM primary escalate on how sure the shared call says it is" */
  it("is sent as it came when its tool does not list its criteria", () => {
    const tools = [
      { name: "finish_test", description: "d", parameters: { type: "object", properties: {} } },
      { name: "finish_test", description: "d", parameters: { type: "object" } },
    ];
    expect(instantEvalScenarioCallWithSurenessOf({ system: "judge", tools })).toEqual({
      system: "judge",
      tools,
    });
  });
});
