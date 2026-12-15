/**
 * Bad answers from the fake upstreams, each ending in a named failure and never a valid result,
 * plus two controls that prove the checks can fail. Known limits of the tool-call reader are
 * pinned as today's behaviour, not as wanted behaviour.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import {
  fitInstantEvalJsonSchema,
  isInstantEvalJudgeLlmKind,
  type InstantEvalJudgeBackendKind,
} from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkAnswerText } from "./answer-check.ts";
import { checkAnswerInput } from "./answer-input-check.ts";
import {
  type DecisionBadCase,
  FAKE_UPSTREAMS,
  installReply,
  type LlmBadCase,
  MODEL,
} from "./fake-upstreams.ts";
import { objectSchema } from "./fixture-types.ts";
import { llmJudgeOnFake } from "./llm-judge-on-fake.ts";
import { INSTRUCTIONS, QUESTION_ID, TOOL } from "./run-constants.ts";
import { runDecisionKind } from "./run-decision-kind.ts";
import { runLlmKind } from "./run-llm-kind.ts";
import type { RunOutcome } from "./run-outcome.ts";
import { isSameVerdict } from "./same-verdict.ts";
import { writeAndCheck } from "./write-and-check.ts";

const SCHEMA = objectSchema({
  properties: {
    reasoning: { type: "string" },
    score: { type: "number", minimum: 0, maximum: 1 },
    passed: { type: "boolean" },
  },
  required: ["reasoning", "score", "passed"],
  extra: { additionalProperties: false },
});
const GOOD = { reasoning: "It answers the question.", score: 0.9, passed: true };

const BOOLEAN_SCHEMA = objectSchema({
  properties: { ok: { type: "boolean", description: "True when the reply is polite." } },
  required: ["ok"],
});
const ENUM_SCHEMA = objectSchema({
  properties: { label: { enum: ["warm", "cold"] } },
  required: ["label"],
});

const KINDS = Object.keys(FAKE_UPSTREAMS) as InstantEvalJudgeBackendKind[];
const LLM_KINDS = KINDS.filter(isInstantEvalJudgeLlmKind);
const DECISION_KINDS = KINDS.filter((kind) => !isInstantEvalJudgeLlmKind(kind));

let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

async function fresh(): Promise<MockAgent> {
  await agent.close();
  agent = new MockAgent();
  agent.disableNetConnect();
  return agent;
}

/** One call of the OpenAI channel with `schema` as the forced tool. */
const callOf = (schema: Record<string, unknown>) => ({
  wire: "openai_responses" as const,
  model: MODEL,
  system: "s",
  user: "u",
  tools: [{ name: TOOL, description: "d", parameters: schema }],
  forcedTool: TOOL,
  timeoutMs: 5_000,
});

const failed = (failure: string): RunOutcome => ({ outcome: "failed", failure }) as RunOutcome;

describe("a bad answer from an LLM kind", () => {
  /** @scenario "A bad answer is caught and never passed on as valid" */
  it.each(LLM_KINDS)("is named and never valid on %s", async (kind) => {
    const bad: LlmBadCase[] = ["broken_json", "prose_around", "refusal", "cut_off"];
    const cutOff =
      kind === "openai_responses" ? failed("no_answer") : failed("does_not_match_schema");
    const expected: Record<LlmBadCase, RunOutcome> = {
      broken_json: failed("no_answer"),
      prose_around: failed("no_answer"),
      refusal: failed("no_answer"),
      cut_off: cutOff,
    };
    for (const badCase of bad) {
      const run = await runLlmKind({
        kind,
        agent: await fresh(),
        schema: SCHEMA,
        reply: { bad: badCase, input: GOOD },
      });
      expect(run.outcome, `${badCase} on ${kind}`).toEqual(expected[badCase]);
    }
  });

  it.each(LLM_KINDS)("catches a wrong type and a missing field on %s", async (kind) => {
    const wrongType = { ...GOOD, passed: "yes" };
    const { score: _score, ...missing } = GOOD;
    for (const input of [wrongType, missing, [GOOD], "text", null]) {
      const run = await runLlmKind({
        kind,
        agent: await fresh(),
        schema: SCHEMA,
        reply: { input },
      });
      expect(run.outcome, JSON.stringify(input)).toEqual(failed("does_not_match_schema"));
    }
  });

  it.each(LLM_KINDS)("catches an extra field the schema forbids on %s", async (kind) => {
    const run = await runLlmKind({
      kind,
      agent: await fresh(),
      schema: SCHEMA,
      reply: { input: { ...GOOD, extra: 1 } },
    });
    expect(run.outcome).toEqual(failed("does_not_match_schema"));
  });
});

describe("a number too large for JSON in an LLM's answer", () => {
  const nullable = objectSchema({
    properties: { verdict: { type: "string" }, reasoning: { type: ["string", "null"] } },
    required: ["verdict", "reasoning"],
  });

  /** @scenario "A bad answer is caught and never passed on as valid" */
  it("is never turned into the null the schema allows", async () => {
    const { channel, fake } = llmJudgeOnFake({ kind: "openai_responses", agent });
    const call = {
      type: "function_call",
      name: TOOL,
      arguments: '{"verdict":"faithful","reasoning":1e400}',
    };
    installReply({ agent, fake, reply: { status: 200, body: { output: [call] } } });
    const answer = await channel.call(callOf(nullable));
    if (answer.outcome !== "answered") throw new Error("not answered");
    expect(checkAnswerInput({ schema: nullable, input: answer.input })).toEqual({
      outcome: "failed",
      failure: "not_json",
    });
  });

  it.each([
    ["at the top", { verdict: "faithful", reasoning: Number.POSITIVE_INFINITY }],
    ["deep down", { verdict: "faithful", reasoning: null, more: [{ n: Number.NaN }] }],
  ])("fails %s", (_name, input) => {
    expect(checkAnswerInput({ schema: nullable, input })).toEqual({
      outcome: "failed",
      failure: "not_json",
    });
  });

  it("leaves a real null valid", () => {
    const input = { verdict: "faithful", reasoning: null };
    expect(checkAnswerInput({ schema: nullable, input })).toEqual({
      outcome: "valid",
      json: input,
    });
  });
});

describe("a bad answer from a decision kind", () => {
  const cases: DecisionBadCase[] = [
    "broken_json",
    "missing_answer",
    "option_not_offered",
    "probability_over_one",
    "refusal",
  ];

  /** @scenario "A bad answer is caught and never passed on as valid" */
  it.each(DECISION_KINDS)("is named and never valid on %s", async (kind) => {
    for (const schema of [BOOLEAN_SCHEMA, ENUM_SCHEMA]) {
      for (const badCase of cases) {
        const run = await runDecisionKind({
          kind,
          agent: await fresh(),
          schema,
          reply: { bad: badCase },
        });
        expect(run.outcome.outcome, `${badCase} on ${kind}`).toBe("failed");
        expect(["no_answer", "channel_failed"]).toContain(
          run.outcome.outcome === "failed" ? run.outcome.failure : "",
        );
        expect(run.log?.bodies.length).toBeGreaterThan(0);
      }
    }
  });

  it("does not write a probability outside 0 to 1, or a choice not offered", () => {
    const boolean = fitInstantEvalJsonSchema({
      schema: BOOLEAN_SCHEMA,
      questionId: QUESTION_ID,
      instructions: INSTRUCTIONS,
    });
    const choice = fitInstantEvalJsonSchema({
      schema: ENUM_SCHEMA,
      questionId: QUESTION_ID,
      instructions: INSTRUCTIONS,
    });
    if (boolean.outcome !== "fits" || choice.outcome !== "fits") throw new Error("refused");
    const over = writeAndCheck({
      fit: boolean,
      schema: BOOLEAN_SCHEMA,
      verdict: { questionId: QUESTION_ID, probability: 1.5 },
    });
    const missing = writeAndCheck({ fit: boolean, schema: BOOLEAN_SCHEMA, verdict: undefined });
    const outside = writeAndCheck({
      fit: choice,
      schema: ENUM_SCHEMA,
      verdict: { questionId: QUESTION_ID, label: "hot" },
    });
    expect(over).toEqual(failed("probability_out_of_range"));
    expect(missing).toEqual(failed("no_answer"));
    expect(outside).toEqual(failed("choice_not_offered"));
  });
});

describe("the controls", () => {
  /** @scenario "A bad answer is caught and never passed on as valid" */
  it("fail a valid JSON whose verdict is flipped", () => {
    const decision = { probability: 0.94 };
    expect(isSameVerdict({ json: { ok: true }, verdictField: "ok", decision })).toBe(true);
    expect(isSameVerdict({ json: { ok: false }, verdictField: "ok", decision })).toBe(false);
    const labelled = { label: "warm" };
    expect(
      isSameVerdict({ json: { label: "cold" }, verdictField: "label", decision: labelled }),
    ).toBe(false);
  });

  /** @scenario "A bad answer is caught and never passed on as valid" */
  it("fail a fill that writes a wrong field", () => {
    const fit = fitInstantEvalJsonSchema({
      schema: BOOLEAN_SCHEMA,
      questionId: QUESTION_ID,
      instructions: INSTRUCTIONS,
    });
    if (fit.outcome !== "fits") throw new Error("refused");
    const filling = fit.fill({
      verdict: { questionId: QUESTION_ID, probability: 0.9 },
      answeredBy: "decision",
    });
    if (filling.outcome !== "filled") throw new Error("not filled");
    const wrong = filling.content.replace('"ok"', '"okay"');
    expect(checkAnswerText({ schema: BOOLEAN_SCHEMA, text: filling.content }).outcome).toBe(
      "valid",
    );
    expect(checkAnswerText({ schema: BOOLEAN_SCHEMA, text: wrong })).toEqual({
      outcome: "failed",
      failure: "does_not_match_schema",
    });
    expect(checkAnswerText({ schema: BOOLEAN_SCHEMA, text: "{" })).toEqual({
      outcome: "failed",
      failure: "not_json",
    });
    expect(checkAnswerText({ schema: BOOLEAN_SCHEMA, text: undefined })).toEqual({
      outcome: "failed",
      failure: "no_answer",
    });
    const draft4 = { ...BOOLEAN_SCHEMA, $schema: "http://json-schema.org/draft-04/schema#" };
    expect(checkAnswerText({ schema: draft4, text: '{"ok":true}' })).toEqual({
      outcome: "failed",
      failure: "schema_not_checkable",
    });
  });
});

/**
 * Known limit on main, not fixed here: the tool-call reader ignores Anthropic's stop_reason and
 * Gemini's finishReason, and reads an OpenAI call with empty arguments as {}. A cut-off answer
 * that still satisfies a loose schema therefore passes the check. Recorded as preExisting.
 */
describe("what the tool-call reader does today with a cut-off answer", () => {
  const LOOSE = objectSchema({ properties: { note: { type: "string" } } });

  it.each(["anthropic_messages", "gemini_generate_content"] as const)(
    "reads a cut-off %s call as an empty object, which a loose schema accepts",
    async (kind) => {
      const run = await runLlmKind({
        kind,
        agent: await fresh(),
        schema: LOOSE,
        reply: { bad: "cut_off", input: { note: "a long note" } },
      });
      expect(run.outcome).toEqual({ outcome: "valid", json: {} });
    },
  );

  it("reads an incomplete OpenAI call with empty arguments as an empty object", async () => {
    const { channel, fake } = llmJudgeOnFake({ kind: "openai_responses", agent });
    installReply({
      agent,
      fake,
      reply: {
        status: 200,
        body: {
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [{ type: "function_call", name: TOOL, arguments: "" }],
        },
      },
    });
    const answer = await channel.call(callOf(LOOSE));
    expect(answer).toMatchObject({ outcome: "answered", input: {} });
  });
});
