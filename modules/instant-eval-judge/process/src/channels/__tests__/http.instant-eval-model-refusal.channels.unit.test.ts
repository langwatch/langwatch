/**
 * A refusal read off each wire: the model's own, or its provider's content filter in its place.
 * Driven through undici's MockAgent; the log lines are read for what they may never hold.
 * @see specs/model-providers/instant-evals-decision-model.feature
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalQuestion } from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import { HttpInstantEvalClassifierChannel } from "../http/http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "../http/http.instant-eval-decision-model.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";

const HOST = "https://judge.example.com";
const TEXT = "user: my order is late";
const WORDS = "I will not judge this";
const UPSET = { id: "upset", kind: "boolean", instructions: "Is the user upset?" } as const;
const RUDE = { id: "rude", kind: "boolean", instructions: "Is the user rude?" } as const;
const REFUSED_LINE = "Instant Evals model refused to judge a text";
const FILTERED = { error: { code: "content_filter", message: `${WORDS}: ${TEXT}` } };

let agent: MockAgent;
let sends: number;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  sends = 0;
});

afterEach(async () => {
  await agent.close();
});

/** Every send gets this answer, so a second attempt would be counted too. */
function replying({ status = 200, body }: { status?: number; body: object }) {
  agent
    .get(HOST)
    .intercept({ path: () => true, method: "POST" })
    .reply(status, () => {
      sends += 1;
      return body;
    })
    .persist();
}

describe("a decision model that refuses a text", () => {
  async function classify({
    wire = "openai_decisions",
    questions = [UPSET],
  }: {
    wire?: "jev" | "openai_decisions";
    questions?: readonly InstantEvalQuestion[];
  } = {}) {
    const { logger, lines } = createTestLogger();
    const channel = HttpInstantEvalDecisionModelChannel.create({
      dispatcher: agent,
      sleep: async () => undefined,
      logger,
    });
    const judgement = await channel.classify({
      text: TEXT,
      questions: [...questions],
      decisionModel: {
        model: "acme/decision-model-a",
        wire,
        providerModel: "decision-model-a",
        endpoint: `${HOST}/v1/decisions`,
        apiKey: "customer-key",
      },
    });
    return { judgement, lines };
  }

  /** @scenario "A model that refuses a text is told apart from one that is down" */
  it.each([
    ["the model's own refusal", 200, { answers: [{ type: "refusal", name: "upset" }] }, undefined],
    ["its provider's content filter", 400, FILTERED, 400],
  ])("skips as refused after one attempt on %s", async (_name, status, body, logged) => {
    replying({ status, body });

    const { judgement, lines } = await classify();

    expect(judgement).toMatchObject({ verdicts: [], skippedReason: "classifier_refused" });
    expect(sends).toBe(1);
    const refusals = lines.filter((line) => line.msg === REFUSED_LINE);
    expect(refusals).toEqual([
      expect.objectContaining({
        reason: "classifier_refused",
        model: "acme/decision-model-a",
        refused: 1,
        asked: 1,
        ...(logged === undefined ? {} : { status: logged }),
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(TEXT);
    expect(JSON.stringify(lines)).not.toContain(WORDS);
  });

  /** @scenario "A question the model refused leaves the other answers in place" */
  it("keeps the answered question's verdict and names the refused one", async () => {
    replying({
      body: {
        answers: [
          { type: "refusal", name: "upset" },
          { type: "predicate", name: "rude", probability: 0.1 },
        ],
      },
    });

    const { judgement, lines } = await classify({ questions: [UPSET, RUDE] });

    expect(judgement.verdicts).toEqual([{ questionId: "rude", probability: 0.1 }]);
    expect(judgement.refusedQuestionIds).toEqual(["upset"]);
    expect(judgement.skippedReason).toBeUndefined();
    expect(lines).toContainEqual(
      expect.objectContaining({ msg: REFUSED_LINE, refused: 1, asked: 2 }),
    );
  });
});

describe("the hosted classifier, when it refuses a text", () => {
  /** @scenario "A model that refuses a text is told apart from one that is down" */
  it("skips as refused, with the tokens it billed", async () => {
    replying({
      body: {
        answers: { upset: { type: "refusal" } },
        usage: { input_tokens: 120, output_tokens: 4 },
      },
    });
    const { logger, lines } = createTestLogger();
    const channel = HttpInstantEvalClassifierChannel.create({
      apiKey: "test-key",
      baseUrl: HOST,
      model: "hosted-model-a",
      dispatcher: agent,
      sleep: async () => undefined,
      logger,
    });

    const judgement = await channel.classify({
      projectId: "project-1",
      text: TEXT,
      questions: [UPSET],
      limiter: MemoryInstantEvalRateLimiter.create(),
    });

    expect(judgement).toMatchObject({
      verdicts: [],
      skippedReason: "classifier_refused",
      refusedQuestionIds: ["upset"],
      inputTokens: 120,
    });
    expect(sends).toBe(1);
    expect(lines.filter((line) => line.msg === REFUSED_LINE)).toEqual([
      expect.objectContaining({
        reason: "classifier_refused",
        model: "hosted-model-a",
        refused: 1,
        asked: 1,
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(TEXT);
    expect(JSON.stringify(judgement)).not.toContain("hosted-model-a");
  });
});

describe("an LLM that refuses a text", () => {
  const USAGE = { input_tokens: 500, output_tokens: 20 };
  const GEMINI_USAGE = { promptTokenCount: 500, candidatesTokenCount: 20 };
  const REFUSALS = [
    [
      "openai_responses",
      "the model's own refusal",
      {
        output: [{ type: "message", content: [{ type: "refusal", refusal: WORDS }] }],
        usage: USAGE,
      },
    ],
    [
      "openai_responses",
      "an answer the content filter stopped",
      {
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
        output: [],
        usage: USAGE,
      },
    ],
    ["anthropic_messages", "a refusal stop", { stop_reason: "refusal", content: [], usage: USAGE }],
    [
      "gemini_generate_content",
      "a blocked prompt",
      { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: GEMINI_USAGE },
    ],
    [
      "gemini_generate_content",
      "a blocked answer",
      { candidates: [{ finishReason: "PROHIBITED_CONTENT" }], usageMetadata: GEMINI_USAGE },
    ],
  ] as const;

  function channel() {
    const { logger, lines } = createTestLogger();
    const llm = HttpInstantEvalLlmJudgeChannel.create({
      keys: {
        anthropic_messages: "key-a",
        openai_responses: "key-b",
        gemini_generate_content: "key-c",
      },
      dispatcher: agent,
      gatewayBaseUrl: HOST,
      logger,
    });
    return { llm, lines };
  }
  const request = { model: "llm-model-a", timeoutMs: 1_000 } as const;
  const expectCountedOnce = (lines: readonly Record<string, unknown>[]) => {
    expect(lines.filter((line) => line.msg === REFUSED_LINE)).toEqual([
      expect.objectContaining({
        msg: REFUSED_LINE,
        reason: "classifier_refused",
        model: "llm-model-a",
        refused: 1,
        asked: 1,
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain(WORDS);
    expect(JSON.stringify(lines)).not.toContain(TEXT);
  };

  /** @scenario "An LLM that refuses a text says so, and its tokens are billed" */
  it.each(REFUSALS)("is skipped as refused on %s, for %s", async (wire, _name, body) => {
    replying({ body });
    const { llm, lines } = channel();

    const answer = await llm.judge({
      ...request,
      wire,
      job: "search",
      question: UPSET,
      text: TEXT,
    });

    expect(answer).toMatchObject({
      outcome: "skipped",
      reason: "classifier_refused",
      inputTokens: 500,
      outputTokens: 20,
    });
    expect(answer).not.toHaveProperty("isRetryable");
    expectCountedOnce(lines);
  });

  /** @scenario "An LLM that refuses a text says so, and its tokens are billed" */
  it.each(REFUSALS)(
    "is skipped as refused on a %s tool call too, for %s",
    async (wire, _n, body) => {
      replying({ body });
      const { llm, lines } = channel();

      const answer = await llm.call({
        ...request,
        wire,
        system: "You are a judge",
        user: TEXT,
        tools: [{ name: "finish_test", description: "Finish", parameters: { type: "object" } }],
        forcedTool: "finish_test",
        maxOutputTokens: 500,
      });

      expect(answer).toMatchObject({
        outcome: "skipped",
        reason: "classifier_refused",
        inputTokens: 500,
      });
      expectCountedOnce(lines);
    },
  );

  /** @scenario "An LLM that refuses a text says so, and its tokens are billed" */
  it("reads a content filter's 400 the same way, and no other 400", async () => {
    replying({ status: 400, body: FILTERED });
    const filtered = channel();
    const ask = { ...request, wire: "openai_responses", job: "search", text: TEXT } as const;

    expect(await filtered.llm.judge({ ...ask, question: UPSET })).toMatchObject({
      outcome: "skipped",
      reason: "classifier_refused",
    });
    expectCountedOnce(filtered.lines);

    await agent.close();
    agent = new MockAgent();
    agent.disableNetConnect();
    replying({ status: 400, body: { error: { code: "invalid_request", message: WORDS } } });
    const other = channel();

    expect(await other.llm.judge({ ...ask, question: UPSET })).toMatchObject({
      outcome: "skipped",
      reason: "classifier_failed",
    });
    expect(other.lines).not.toContainEqual(expect.objectContaining({ msg: REFUSED_LINE }));
  });
});
