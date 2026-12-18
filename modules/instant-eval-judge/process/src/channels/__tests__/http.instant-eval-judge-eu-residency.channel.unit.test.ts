/**
 * The routed legs the judge sends on LangWatch's keys reach only EU hosts: OpenAI's EU host
 * directly, Anthropic and Gemini only through the gateway. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-eu-residency.feature
 */

import type { InstantEvalBooleanQuestion } from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";

const QUESTION: InstantEvalBooleanQuestion = {
  id: "upset",
  kind: "boolean",
  instructions: "Is the user upset?",
};
const GATEWAY = "https://gateway.example.com";
const EU_OPENAI = "https://eu.api.openai.com";

let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

const judgeRequest = (
  wire: "anthropic_messages" | "openai_responses" | "gemini_generate_content",
) => ({
  wire,
  model: "llm-model",
  job: "search" as const,
  question: QUESTION,
  text: "user: my order is late",
  timeoutMs: 1_000,
});

const evaluationAnswer = {
  output: [
    {
      type: "function_call",
      name: "evaluation",
      arguments: JSON.stringify({ reasoning: "r", result: true }),
    },
  ],
  usage: { input_tokens: 10, output_tokens: 2 },
};

const decisionsAnswer = {
  answers: [{ type: "predicate", name: "upset", probability: 0.5 }],
  usage: { input_tokens: 10 },
};

const PINO_WARN = 40;
const warningsOf = (lines: ReturnType<typeof createTestLogger>["lines"]) =>
  lines.filter((line) => line.level === PINO_WARN);

describe("given no gateway and no OpenAI origin setting", () => {
  /** @scenario "The OpenAI legs call OpenAI's EU host by default" */
  it("sends the OpenAI Responses and decisions legs to OpenAI's EU host", async () => {
    const pool = agent.get(EU_OPENAI);
    pool.intercept({ path: "/v1/responses", method: "POST" }).reply(200, evaluationAnswer);
    pool.intercept({ path: "/v1/decisions", method: "POST" }).reply(200, decisionsAnswer);

    const answer = await HttpInstantEvalLlmJudgeChannel.create({
      keys: { openai_responses: "lw-openai" },
      dispatcher: agent,
    }).judge(judgeRequest("openai_responses"));
    const judgement = await HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    }).classify({ text: "user: late", questions: [QUESTION], model: "decision-model-a" });

    expect(answer).toMatchObject({ outcome: "answered" });
    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0.5 }]);
    agent.assertNoPendingInterceptors();
  });
});

describe("given an operator names the OpenAI origin", () => {
  /** @scenario "An operator may name the OpenAI origin the direct legs use" */
  it("sends the OpenAI legs to that origin", async () => {
    const origin = "https://openai.example.eu";
    const pool = agent.get(origin);
    pool.intercept({ path: "/v1/responses", method: "POST" }).reply(200, evaluationAnswer);
    pool.intercept({ path: "/v1/decisions", method: "POST" }).reply(200, decisionsAnswer);

    const answer = await HttpInstantEvalLlmJudgeChannel.create({
      keys: { openai_responses: "lw-openai" },
      dispatcher: agent,
      openAiOrigin: origin,
    }).judge(judgeRequest("openai_responses"));
    const judgement = await HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
      openAiOrigin: origin,
    }).classify({ text: "user: late", questions: [QUESTION], model: "decision-model-a" });

    expect(answer).toMatchObject({ outcome: "answered" });
    expect(judgement.verdicts).toHaveLength(1);
    agent.assertNoPendingInterceptors();
  });
});

describe("given no gateway and an Anthropic or a Gemini key", () => {
  /** @scenario "The Anthropic and Gemini legs never call their vendors directly" */
  it.each(["anthropic_messages", "gemini_generate_content"] as const)(
    "skips the %s leg as not configured, sends nothing and names the leg in a warning",
    async (wire) => {
      const { logger, lines } = createTestLogger();
      const channel = HttpInstantEvalLlmJudgeChannel.create({
        keys: { [wire]: "lw-key" },
        dispatcher: agent,
        logger,
      });

      const judged = await channel.judge(judgeRequest(wire));
      const called = await channel.call({
        wire,
        model: "llm-model",
        system: "s",
        user: "u",
        tools: [{ name: "finish", description: "d", parameters: { type: "object" } }],
        timeoutMs: 1_000,
      });

      expect(judged).toMatchObject({ outcome: "skipped", reason: "classifier_not_configured" });
      expect(called).toMatchObject({ outcome: "skipped", reason: "classifier_not_configured" });
      expect(warningsOf(lines)[0]).toMatchObject({ wires: [wire] });
    },
  );
});

describe("given the gateway is configured", () => {
  /** @scenario "Through the gateway the Anthropic and Gemini legs still run" */
  it("sends the Anthropic and Gemini legs to the gateway's matching surfaces", async () => {
    const pool = agent.get(GATEWAY);
    pool.intercept({ path: "/v1/messages", method: "POST" }).reply(200, {
      content: [{ type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } }],
    });
    pool
      .intercept({ path: "/v1beta/models/llm-model:generateContent", method: "POST" })
      .reply(200, {
        candidates: [
          {
            content: {
              parts: [
                { functionCall: { name: "evaluation", args: { reasoning: "r", result: true } } },
              ],
            },
          },
        ],
      });
    const { logger, lines } = createTestLogger();
    const channel = HttpInstantEvalLlmJudgeChannel.create({
      keys: { anthropic_messages: "vk", gemini_generate_content: "vk" },
      dispatcher: agent,
      gatewayBaseUrl: GATEWAY,
      logger,
    });

    const anthropic = await channel.judge(judgeRequest("anthropic_messages"));
    const gemini = await channel.judge(judgeRequest("gemini_generate_content"));

    expect(anthropic).toMatchObject({ outcome: "answered" });
    expect(gemini).toMatchObject({ outcome: "answered" });
    expect(warningsOf(lines)).toEqual([]);
    agent.assertNoPendingInterceptors();
  });
});
