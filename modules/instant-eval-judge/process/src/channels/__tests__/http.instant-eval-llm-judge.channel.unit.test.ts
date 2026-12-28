/**
 * The router's LLM legs and hosted Decisions leg over a stand-in socket: the forced tool call
 * each sends, the verdict read back, and the skip each failure maps to. No network.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type {
  InstantEvalBooleanQuestion,
  InstantEvalCategoryQuestion,
  InstantEvalScoreQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";
import type { InstantEvalLlmLateUsage } from "../instant-eval-llm-judge.channel.ts";

const QUESTION: InstantEvalBooleanQuestion = {
  id: "upset",
  kind: "boolean",
  instructions: "Is the user upset?",
};

let agent: MockAgent;

const sentText = (body: unknown): string => (typeof body === "string" ? body : "");

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

/** Anthropic has no EU host off the gateway, so its leg is read through the gateway's surface. */
const GATEWAY = "https://gateway.example.com";

function llm(keys = { anthropic_messages: "lw-anthropic", openai_responses: "lw-openai" }) {
  const direct = HttpInstantEvalLlmJudgeChannel.create({ keys, dispatcher: agent });
  const viaGateway = HttpInstantEvalLlmJudgeChannel.create({
    keys,
    dispatcher: agent,
    gatewayBaseUrl: GATEWAY,
  });
  const on = (wire: string) => (wire === "anthropic_messages" ? viaGateway : direct);
  return {
    judge: (...args: Parameters<typeof direct.judge>) => on(args[0].wire).judge(...args),
    call: (...args: Parameters<typeof direct.call>) => on(args[0].wire).call(...args),
  };
}

const request = (wire: "anthropic_messages" | "openai_responses") => ({
  wire,
  model: wire === "anthropic_messages" ? "llm-model-a" : "llm-model-b",
  job: "search" as const,
  question: QUESTION,
  text: "user: my order is late",
  timeoutMs: 1_000,
});

describe("HttpInstantEvalLlmJudgeChannel", () => {
  /** @scenario "The LLM legs send one forced yes-or-no tool call and read it back" */
  it("forces the evaluation tool on Anthropic Messages and reads its result", async () => {
    let sent: Record<string, unknown> = {};
    let headers: Record<string, string> = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, (options) => {
        sent = JSON.parse(sentText(options.body)) as Record<string, unknown>;
        headers = options.headers as Record<string, string>;
        return {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: false } },
          ],
          usage: { input_tokens: 2000, output_tokens: 100 },
        };
      });

    const answer = await llm().judge(request("anthropic_messages"));

    expect(answer).toEqual({
      outcome: "answered",
      verdict: false,
      inputTokens: 2000,
      outputTokens: 100,
    });
    expect(headers["x-api-key"]).toBe("lw-anthropic");
    expect(sent.tool_choice).toEqual({ type: "tool", name: "evaluation" });
    expect(sent.model).toBe("llm-model-a");
    expect(JSON.stringify(sent.messages)).toContain(
      "Answer this question about the text above with true (yes) or false (no): Is the user upset?",
    );
  });

  /** @scenario "An LLM leg tells the caller when it shortened a text too long for it" */
  it("reports the size before and after when it cuts a text, and logs it", async () => {
    const { logger, lines } = createTestLogger();
    const channel = HttpInstantEvalLlmJudgeChannel.create({
      keys: { anthropic_messages: "lw-anthropic" },
      dispatcher: agent,
      gatewayBaseUrl: GATEWAY,
      logger,
    });
    let sent = "";
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, (options) => {
        sent = sentText(options.body);
        return {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
          ],
          usage: { input_tokens: 13_000, output_tokens: 10 },
        };
      });
    const text = `${"first ".repeat(100)}${"middle ".repeat(300_000)}${"last ".repeat(100)}`;

    const answer = await channel.judge({ ...request("anthropic_messages"), text });

    expect(answer.outcome).toBe("answered");
    const fitting = answer.outcome === "answered" ? answer.textFitting : undefined;
    expect(fitting?.originalTokens).toBeGreaterThan(500_000);
    expect(fitting?.fittedTokens).toBeLessThanOrEqual(128_000);
    expect(sent.length).toBeLessThan(text.length);
    // Both ends are kept, with the marker between them; the middle is what was cut.
    expect(sent).toContain("first first");
    expect(sent).toContain("last last");
    expect(sent).toMatch(/tokens omitted from the middle/);
    expect(
      lines.filter((line) => line.level === 40 && String(line.msg).includes("shortened")),
    ).toHaveLength(1);
  });

  /** @scenario "An LLM leg tells the caller when it shortened a text too long for it" */
  it("reports no sizes for a text within its budget", async () => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, {
        content: [
          { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
        ],
        usage: { input_tokens: 20, output_tokens: 10 },
      });

    const answer = await llm().judge(request("anthropic_messages"));

    expect(answer).not.toHaveProperty("textFitting");
  });

  /** @scenario "The LLM legs send one forced yes-or-no tool call and read it back" */
  it("forces the evaluation function on OpenAI Responses and reads its arguments", async () => {
    let sent: Record<string, unknown> = {};
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, (options) => {
        sent = JSON.parse(sentText(options.body)) as Record<string, unknown>;
        return {
          output: [
            {
              type: "function_call",
              name: "evaluation",
              arguments: JSON.stringify({ reasoning: "r", result: true }),
            },
          ],
          usage: { input_tokens: 500, output_tokens: 50 },
        };
      });

    const answer = await llm().judge({ ...request("openai_responses"), job: "llm_judge" });

    expect(answer).toMatchObject({ outcome: "answered", verdict: true, inputTokens: 500 });
    expect(sent.tool_choice).toEqual({ type: "function", name: "evaluation" });
    expect(sent.store).toBe(false);
    const [developer] = sent.input as { content: string }[];
    expect(developer?.content.startsWith("Is the user upset?\n\n")).toBe(true);
  });

  /** @scenario "An unsure LLM primary escalates on how sure it says it is" */
  it("asks how sure the model is in the same call and reads the number beside the answer", async () => {
    const sent: string[] = [];
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, (options) => {
        sent.push(sentText(options.body));
        const said = { reasoning: "r", result: true, probability: 85 };
        return {
          output: [{ type: "function_call", name: "evaluation", arguments: JSON.stringify(said) }],
          usage: { input_tokens: 500, output_tokens: 50 },
        };
      });

    const answer = await llm().judge({ ...request("openai_responses"), asksSureness: true });

    expect(answer).toMatchObject({ outcome: "answered", verdict: true, statedPercent: 85 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('"required":["reasoning","result","probability"]');
  });

  /** @scenario "The LLM legs send one forced yes-or-no tool call and read it back" */
  it.each([
    [401, "classifier_key_invalid"],
    [429, "classifier_rate_limited"],
    [413, "classifier_input_too_large"],
    [503, "classifier_provider_unavailable"],
  ])("maps a %i to %s and keeps no provider text", async (status, reason) => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(status, { error: { message: "secret provider detail" } });

    const answer = await llm().judge(request("openai_responses"));

    expect(answer).toEqual({
      outcome: "skipped",
      reason,
      ...(status === 429 || status >= 500 ? { isRetryable: true } : {}),
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  /** @scenario "A retry waits as long as the refusal asks" */
  it.each([
    ["2", 2_000],
    ["0.4", 400],
    ["0", undefined],
    ["soon", undefined],
  ])("tells a refusal's Retry-After of %s as %s ms", async (header, retryAfterMs) => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(429, {}, { headers: { "retry-after": header } });

    const answer = await llm().judge(request("openai_responses"));

    expect("retryAfterMs" in answer ? answer.retryAfterMs : undefined).toBe(retryAfterMs);
  });

  it("skips an answer without an evaluation call as failed, keeping its billed tokens", async () => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, { content: [{ type: "text", text: "yes" }], usage: { input_tokens: 7 } });

    const answer = await llm().judge(request("anthropic_messages"));

    expect(answer).toMatchObject({
      outcome: "skipped",
      reason: "classifier_failed",
      inputTokens: 7,
    });
  });

  it("skips as not configured when the wire has no key, sending nothing", async () => {
    const answer = await llm({ anthropic_messages: "lw-anthropic" } as never).judge(
      request("openai_responses"),
    );
    expect(answer).toMatchObject({ outcome: "skipped", reason: "classifier_not_configured" });
  });

  it("skips as unavailable when the socket fails", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .replyWithError(new Error("socket hang up"));

    const answer = await llm().judge(request("openai_responses"));

    expect(answer).toMatchObject({
      outcome: "skipped",
      reason: "classifier_provider_unavailable",
      isUsageUnread: true,
    });
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("marks a call past its timeout as usage unread, with no tokens", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, { usage: { input_tokens: 500, output_tokens: 900 } })
      .delay(500);

    const answer = await llm().judge({ ...request("openai_responses"), timeoutMs: 20 });

    expect(answer).toEqual({
      outcome: "skipped",
      reason: "classifier_provider_unavailable",
      inputTokens: 0,
      outputTokens: 0,
      isUsageUnread: true,
      isTimedOut: true,
    });
  });

  /** @scenario "A model that runs out of its time says so, and a slow refusal does not" */
  it("says it timed out when the headers came and the body did not", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"output": [');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const channel = HttpInstantEvalLlmJudgeChannel.create({
        keys: { openai_responses: "lw-openai" },
        openAiOrigin: `http://127.0.0.1:${port}`,
      });

      const answer = await channel.judge({ ...request("openai_responses"), timeoutMs: 200 });

      expect(answer).toMatchObject({ outcome: "skipped", isUsageUnread: true, isTimedOut: true });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it("throws the caller's stop when it lands in the middle of the answer", async () => {
    const stop = new AbortController();
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"output": [');
      setTimeout(() => stop.abort(new DOMException("stopped", "AbortError")), 50);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const channel = HttpInstantEvalLlmJudgeChannel.create({
        keys: { openai_responses: "lw-openai" },
        openAiOrigin: `http://127.0.0.1:${port}`,
      });

      const answer = channel.judge(request("openai_responses"), stop.signal);

      await expect(answer).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  /** @scenario "A send given up on is left to finish and its tokens are reported late" */
  it("reports the tokens of a call past its timeout once the answer lands", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, { usage: { input_tokens: 500, output_tokens: 900 } })
      .delay(200);
    const onLateUsage = vi.fn<InstantEvalLlmLateUsage>();

    const answer = await llm().judge({
      ...request("openai_responses"),
      timeoutMs: 20,
      onLateUsage,
    });

    expect(answer).toMatchObject({ outcome: "skipped", isUsageUnread: true });
    expect(onLateUsage).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(onLateUsage).toHaveBeenCalledExactlyOnceWith({ inputTokens: 500, outputTokens: 900 }),
    );
  });

  /** @scenario "An answer that reports no usage is billed from its size" */
  it("counts an answer with no usage from the bytes sent and received", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, {
        output: [{ type: "function_call", name: "evaluation", arguments: '{"result":true}' }],
      });

    const answer = await llm().judge(request("openai_responses"));

    expect(answer).toMatchObject({ outcome: "answered", verdict: true });
    expect(answer.inputTokens).toBeGreaterThan(100);
    expect(answer.outputTokens).toBeGreaterThan(10);
  });

  /** @scenario "A provider call that went out with no usage back keeps its hold on the ceiling" */
  it("does not mark a refused call, which the provider answered, as usage unread", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(429, { error: { message: "slow down" } });

    const answer = await llm().judge(request("openai_responses"));

    expect(answer).not.toHaveProperty("isUsageUnread");
    expect(answer).not.toHaveProperty("isTimedOut");
  });

  /** @scenario "A model that runs out of its time says so, and a slow refusal does not" */
  it("keeps a slow 503 an ordinary failure", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(503, {})
      .delay(100);

    const answer = await llm().judge({ ...request("openai_responses"), timeoutMs: 5_000 });

    expect(answer).toMatchObject({ reason: "classifier_provider_unavailable" });
    expect(answer).not.toHaveProperty("isTimedOut");
  });
});

const POLITE: InstantEvalScoreQuestion = {
  id: "polite",
  kind: "score",
  instructions: "Rate how polite the reply is.",
  range: { min: 1, max: 5 },
};

const TOPIC: InstantEvalCategoryQuestion = {
  id: "topic",
  kind: "category",
  instructions: "Which topic does the user ask about?",
  options: [
    { name: "billing", description: "invoices and charges" },
    { name: "shipping", description: "" },
  ],
};

function anthropicAnswering(
  input: Record<string, unknown>,
  sent: { body?: Record<string, unknown> },
) {
  agent
    .get(GATEWAY)
    .intercept({ path: "/v1/messages", method: "POST" })
    .reply(200, (options) => {
      sent.body = JSON.parse(sentText(options.body)) as Record<string, unknown>;
      return {
        content: [{ type: "tool_use", name: "evaluation", input: { reasoning: "r", ...input } }],
        usage: { input_tokens: 300, output_tokens: 40 },
      };
    });
}

describe("HttpInstantEvalLlmJudgeChannel, given a backend's reasoning effort", () => {
  const answering = (capture: (body: string) => void) =>
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, (options) => {
        capture(sentText(options.body));
        return {
          output: [
            {
              type: "function_call",
              name: "evaluation",
              arguments: JSON.stringify({ reasoning: "r", result: true }),
            },
          ],
          // A reasoning model reports its reasoning inside the output tokens.
          usage: { input_tokens: 500, output_tokens: 900 },
        };
      });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it("sends the effort on OpenAI Responses and bills the reasoning as output", async () => {
    let sent = "";
    answering((body) => (sent = body));

    const answer = await llm().judge({ ...request("openai_responses"), reasoningEffort: "high" });

    expect((JSON.parse(sent) as Record<string, unknown>).reasoning).toEqual({ effort: "high" });
    expect(answer).toMatchObject({ outcome: "answered", inputTokens: 500, outputTokens: 900 });
  });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it("sends the body unchanged, key for key, when the backend sets none", async () => {
    let sent = "";
    answering((body) => (sent = body));

    await llm().judge(request("openai_responses"));

    const body = JSON.parse(sent) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual([
      "model",
      "input",
      "max_output_tokens",
      "store",
      "tools",
      "tool_choice",
    ]);
    expect(body).toMatchObject({ model: "llm-model-b", max_output_tokens: 8000, store: false });
  });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it("adds only the effort to that body, in the same place every time", async () => {
    const bodies: string[] = [];
    answering((body) => bodies.push(body));
    answering((body) => bodies.push(body));

    await llm().judge(request("openai_responses"));
    await llm().judge({ ...request("openai_responses"), reasoningEffort: "medium" });

    const [plain, withEffort] = bodies.map((body) => JSON.parse(body) as Record<string, unknown>);
    const { reasoning, max_output_tokens, ...rest } = withEffort!;
    expect(reasoning).toEqual({ effort: "medium" });
    expect(max_output_tokens).toBe(32_000);
    expect(rest).toEqual({ ...plain, max_output_tokens: undefined });
    expect(Object.keys(withEffort!)).toEqual([
      "model",
      "input",
      "max_output_tokens",
      "reasoning",
      "store",
      "tools",
      "tool_choice",
    ]);
  });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it.each([
    ["none", 8_000],
    ["minimal", 32_000],
    ["low", 32_000],
    ["high", 32_000],
  ] as const)("asks effort %s with an output cap of %i tokens", async (effort, cap) => {
    let sent = "";
    answering((body) => (sent = body));

    await llm().judge({ ...request("openai_responses"), reasoningEffort: effort });

    expect((JSON.parse(sent) as Record<string, unknown>).max_output_tokens).toBe(cap);
  });

  /** @scenario "A backend that reasons waits long enough to write its output cap" */
  it("sends a backend's own output cap on either wire, reasoning or not", async () => {
    let openAi = "";
    answering((body) => (openAi = body));
    const anthropic: { body?: Record<string, unknown> } = {};
    anthropicAnswering({ result: true }, anthropic);

    await llm().judge({
      ...request("openai_responses"),
      reasoningEffort: "high",
      maxOutputTokens: 1_100,
    });
    await llm().judge({ ...request("anthropic_messages"), maxOutputTokens: 500 });

    expect((JSON.parse(openAi) as Record<string, unknown>).max_output_tokens).toBe(1_100);
    expect(anthropic.body?.max_tokens).toBe(500);
  });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it("skips an answer stopped at the output cap before its call, billing and naming it", async () => {
    const warned: unknown[][] = [];
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "reasoning", summary: [] }],
        usage: { input_tokens: 500, output_tokens: 32_000 },
      });

    const answer = await HttpInstantEvalLlmJudgeChannel.create({
      keys: { openai_responses: "lw-openai" },
      dispatcher: agent,
      logger: { warn: (...args: unknown[]) => void warned.push(args), error: () => undefined },
    }).judge({ ...request("openai_responses"), reasoningEffort: "high" });

    expect(answer).toEqual({
      outcome: "skipped",
      reason: "classifier_failed",
      inputTokens: 500,
      outputTokens: 32_000,
    });
    expect(warned).toEqual([
      [
        expect.objectContaining({ stoppedBy: "max_output_tokens", reasoningEffort: "high" }),
        "Instant Evals LLM leg stopped before its evaluation call",
      ],
    ]);
  });

  /** @scenario "A reasoning effort is sent only when the backend sets one" */
  it("never sends one on Anthropic Messages, which the table refuses it on", async () => {
    let sent = "";
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, (options) => {
        sent = sentText(options.body);
        return {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
          ],
        };
      });

    await llm().judge({ ...request("anthropic_messages"), reasoningEffort: "high" });

    expect(JSON.parse(sent)).not.toHaveProperty("reasoning");
  });
});

describe("HttpInstantEvalLlmJudgeChannel, given a score or category question", () => {
  /** @scenario "The LLM legs send one forced score or category tool call and read it back" */
  it("asks an evaluator's score on its range and reads the number back", async () => {
    const sent: { body?: Record<string, unknown> } = {};
    anthropicAnswering({ score: 4 }, sent);

    const answer = await llm().judge({
      ...request("anthropic_messages"),
      job: "llm_judge",
      question: POLITE,
    });

    expect(answer).toEqual({ outcome: "answered", score: 4, inputTokens: 300, outputTokens: 40 });
    const [tool] = (sent.body?.tools ?? []) as {
      input_schema: { properties: Record<string, unknown> };
    }[];
    expect(tool?.input_schema.properties.score).toEqual({
      type: "number",
      minimum: 1,
      maximum: 5,
      description: "The score on the instructions' scale, from 1 to 5.",
    });
    expect(String(sent.body?.system)).toContain("on a scale from 1 (the lowest they allow) to 5");
    expect(String(sent.body?.system)).toContain("map it linearly onto this one");
    expect(JSON.stringify(sent.body?.messages)).toContain("Score from 1 to 5.");
  });

  /** @scenario "The LLM legs send one forced score or category tool call and read it back" */
  it.each([[9], ["high"], [null]])(
    "reads a score of %j, outside the range or not a number, as no answer",
    async (score) => {
      anthropicAnswering({ score }, {});

      const answer = await llm().judge({ ...request("anthropic_messages"), question: POLITE });

      expect(answer).toMatchObject({
        outcome: "skipped",
        reason: "classifier_failed",
        inputTokens: 300,
      });
    },
  );

  /** @scenario "The LLM legs send one forced score or category tool call and read it back" */
  it("asks a search category from the offered names and reads a label, ignoring case", async () => {
    let sent: Record<string, unknown> = {};
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, (options) => {
        sent = JSON.parse(sentText(options.body)) as Record<string, unknown>;
        return {
          output: [
            {
              type: "function_call",
              name: "evaluation",
              arguments: JSON.stringify({ reasoning: "r", label: " Shipping " }),
            },
          ],
          usage: { input_tokens: 500, output_tokens: 50 },
        };
      });

    const answer = await llm().judge({ ...request("openai_responses"), question: TOPIC });

    expect(answer).toMatchObject({ outcome: "answered", label: "shipping" });
    const [tool] = sent.tools as { parameters: { properties: { label: { enum: string[] } } } }[];
    expect(tool?.parameters.properties.label.enum).toEqual(["billing", "shipping"]);
    const [, user] = sent.input as { content: string }[];
    expect(user?.content).toContain(
      "Answer this question about the text above with one of the categories below: Which topic does the user ask about?\n\n# Categories\n- billing: invoices and charges\n- shipping",
    );
  });

  /** @scenario "The LLM legs send one forced score or category tool call and read it back" */
  it("reads a label the question never offered as no answer", async () => {
    anthropicAnswering({ label: "refunds" }, {});

    const answer = await llm().judge({ ...request("anthropic_messages"), question: TOPIC });

    expect(answer).toMatchObject({ outcome: "skipped", reason: "classifier_failed" });
  });
});

describe("HttpInstantEvalHostedDecisionsChannel", () => {
  /** @scenario "A Decisions call on LangWatch's key caches only what it marks" */
  it("asks the Decisions API with LangWatch's key and keeps the billed input tokens", async () => {
    let authorization: unknown;
    let body: unknown;
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(200, (options) => {
        authorization = (options.headers as Record<string, string>).authorization;
        body = typeof options.body === "string" ? JSON.parse(options.body) : undefined;
        return {
          answers: [{ type: "predicate", name: "upset", probability: 0.81 }],
          usage: { input_tokens: 1000 },
        };
      });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    const judgement = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "decision-model-a",
    });

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0.81 }]);
    expect(judgement.inputTokens).toBe(1000);
    expect(authorization).toBe("Bearer lw-decisions");
    // The model is the table's, never a default the code holds.
    expect(body).toMatchObject({ model: "decision-model-a" });
    expect(body).toMatchObject({ prompt_cache_options: { mode: "explicit" } });
  });

  /** @scenario "A backend sends a refused call once more when its table entry says so" */
  it.each([
    [429, true],
    [503, true],
    [400, undefined],
  ])("says whether a %i may be sent again, sending it once itself", async (status, isRetryable) => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(status, { error: { message: "refused" } });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    const answer = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "decision-model-a",
    });

    expect(answer.verdicts).toEqual([]);
    expect(answer.isRetryable).toBe(isRetryable);
  });

  /** @scenario "A retry waits as long as the refusal asks" */
  it("tells how long a refusal asked to wait", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(429, {}, { headers: { "retry-after": "2" } });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    const answer = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "decision-model-a",
    });

    expect(answer).toMatchObject({ isRetryable: true, retryAfterMs: 2_000 });
  });

  /** @scenario "A decision-model leg is billed for its output tokens too" */
  it("keeps the billed output tokens too, so the leg is priced for them", async () => {
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(200, {
        answers: [{ type: "predicate", name: "upset", probability: 0.81 }],
        usage: { input_tokens: 1000, output_tokens: 12 },
      });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    const judgement = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "decision-model-a",
    });

    expect(judgement).toMatchObject({ inputTokens: 1000, outputTokens: 12 });
  });

  /** @scenario "A model that runs out of its time says so, and a slow refusal does not" */
  it("ends with the leg's own timeout when it cuts the body off, not with an empty answer", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"answers": ');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const channel = HttpInstantEvalHostedDecisionsChannel.create({
        apiKey: "lw-openai",
        openAiOrigin: `http://127.0.0.1:${port}`,
      });

      const answer = channel.classify(
        { text: "hello", questions: [QUESTION], model: "decision-model-a" },
        AbortSignal.timeout(200),
      );

      await expect(answer).rejects.toMatchObject({ name: "TimeoutError" });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  /** @scenario "Decisions and LLM legs draw on the rate limiter too" */
  it("sends once per call through a 429 and a 503, so each send is one the router paced", async () => {
    let sends = 0;
    const reply = (statusCode: number, body: unknown = {}) =>
      agent
        .get("https://eu.api.openai.com")
        .intercept({ path: "/v1/decisions", method: "POST" })
        .reply(() => {
          sends += 1;
          return { statusCode, data: JSON.stringify(body) };
        });
    reply(429);
    reply(503);
    reply(200, {
      answers: [{ type: "predicate", name: "upset", probability: 0.81 }],
      usage: { input_tokens: 1000 },
    });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });
    const call = () =>
      channel.classify({ text: "user: late", questions: [QUESTION], model: "decision-model-a" });

    expect((await call()).skippedReason).toBeDefined();
    expect(sends).toBe(1);
    expect((await call()).skippedReason).toBe("classifier_provider_unavailable");
    expect(sends).toBe(2);
    const answered = await call();
    expect(sends).toBe(3);
    expect(answered.verdicts).toEqual([{ questionId: "upset", probability: 0.81 }]);
  });

  /** @scenario "The router's own Decisions leg never names a LangWatch model" */
  it("sends nothing for a langwatch/ model, which would loop into the gateway's door", async () => {
    let sends = 0;
    agent
      .get("https://eu.api.openai.com")
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(() => {
        sends += 1;
        return { statusCode: 200, data: JSON.stringify({ answers: [] }) };
      })
      .persist();
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    const judgement = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "langwatch/instant-preview",
    });

    expect(judgement.skippedReason).toBe("classifier_not_configured");
    expect(sends).toBe(0);
  });
});
