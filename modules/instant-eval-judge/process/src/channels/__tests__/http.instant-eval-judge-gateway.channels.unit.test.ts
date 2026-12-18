/**
 * The router's backend legs through the LangWatch gateway: one virtual key, the gateway's own
 * path and auth header per surface, and today's direct calls when either setting is missing.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import { InstantEvalGatewayMisconfiguredError } from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstantEvalJudgeModule } from "../../app/instant-eval-judge.app.ts";
import { INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS } from "../../rules/instant-eval-gateway-key.rules.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import {
  HttpInstantEvalJudgeChannels,
  httpInstantEvalJudgeChannelsOf,
} from "../http/http.instant-eval-judge.channels.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../memory/memory.instant-eval-provider-spend.channel.ts";

const GATEWAY = "https://gateway.example.com";
const QUESTION = { id: "upset", kind: "boolean", instructions: "Is the user upset?" } as const;

let agent: MockAgent;

let previous: Dispatcher;

beforeEach(() => {
  previous = getGlobalDispatcher();
  agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
  vi.clearAllMocks();
});

afterEach(async () => {
  setGlobalDispatcher(previous);
  await agent.close();
});

const request = (wire: "anthropic_messages" | "openai_responses" | "gemini_generate_content") => ({
  wire,
  model: "llm-model-a",
  job: "search" as const,
  question: QUESTION,
  text: "user: late",
  timeoutMs: 1_000,
});

function llm(baseUrl = `${GATEWAY}/`) {
  return HttpInstantEvalLlmJudgeChannel.create({
    keys: {
      anthropic_messages: "vk",
      openai_responses: "vk",
      gemini_generate_content: "vk",
    },
    gatewayBaseUrl: baseUrl,
    dispatcher: agent,
  });
}

describe("HttpInstantEvalLlmJudgeChannel through the gateway", () => {
  /** @scenario "Each leg calls the gateway's matching surface with the virtual key" */
  it("sends Anthropic Messages to /v1/messages with x-api-key", async () => {
    let headers: Record<string, string> = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, (options) => {
        headers = options.headers as Record<string, string>;
        return {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
          ],
          usage: { input_tokens: 10, output_tokens: 2 },
        };
      });

    const answer = await llm().judge(request("anthropic_messages"));

    expect(answer).toMatchObject({ outcome: "answered", verdict: true, inputTokens: 10 });
    expect(headers["x-api-key"]).toBe("vk");
  });

  /** @scenario "Each leg calls the gateway's matching surface with the virtual key" */
  it("sends OpenAI Responses to /v1/responses with a bearer key", async () => {
    let headers: Record<string, string> = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(200, (options) => {
        headers = options.headers as Record<string, string>;
        return {
          output: [
            {
              type: "function_call",
              name: "evaluation",
              arguments: JSON.stringify({ reasoning: "r", result: true }),
            },
          ],
          usage: { input_tokens: 5, output_tokens: 1 },
        };
      });

    const answer = await llm().judge(request("openai_responses"));

    expect(answer).toMatchObject({ outcome: "answered", inputTokens: 5 });
    expect(headers.authorization).toBe("Bearer vk");
  });

  /** @scenario "Each leg calls the gateway's matching surface with the virtual key" */
  it("sends Gemini to /v1beta/models/{model}:generateContent with x-goog-api-key", async () => {
    let headers: Record<string, string> = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1beta/models/llm-model-a:generateContent", method: "POST" })
      .reply(200, (options) => {
        headers = options.headers as Record<string, string>;
        return {
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: "evaluation", args: { reasoning: "r", result: true } } },
                ],
              },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 },
        };
      });

    const answer = await llm().judge(request("gemini_generate_content"));

    expect(answer).toMatchObject({ outcome: "answered", inputTokens: 4 });
    expect(headers["x-goog-api-key"]).toBe("vk");
  });

  /** @scenario "A gateway failure is a skip, and the leg timeout still applies" */
  it("skips a gateway 503 without keeping its text", async () => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(503, { error: { message: "internal gateway detail" } });

    const answer = await llm().judge(request("anthropic_messages"));

    expect(answer).toEqual({
      outcome: "skipped",
      reason: "classifier_provider_unavailable",
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});

describe("HttpInstantEvalHostedDecisionsChannel through the gateway", () => {
  /** @scenario "Each leg calls the gateway's matching surface with the virtual key" */
  it("sends Decisions to /v1/decisions with a bearer key, still billed to LangWatch", async () => {
    let authorization: unknown;
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/decisions", method: "POST" })
      .reply(200, (options) => {
        authorization = (options.headers as Record<string, string>).authorization;
        return {
          answers: [{ type: "predicate", name: "upset", probability: 0.5 }],
          usage: { input_tokens: 100, output_tokens: 3 },
        };
      });
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "vk",
      gatewayBaseUrl: GATEWAY,
      dispatcher: agent,
    });

    const judgement = await channel.classify({
      text: "user: late",
      questions: [QUESTION],
      model: "decision-model-a",
    });

    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0.5 }]);
    expect(authorization).toBe("Bearer vk");
  });
});

const GATEWAY_ENV = {
  INSTANT_EVAL_GATEWAY_API_KEY: "vk",
  OPENAI_API_KEY: "platform-openai",
  ANTHROPIC_API_KEY: "platform-anthropic",
};

/** What the gateway holds for the virtual key; `config` is read as the gateway reads it. */
type KeyRecord = { config: unknown; revokedAt?: object | null } | null;

/** A spend door whose key lookup answers `record`, counting the lookups. */
function spendHolding(initial: KeyRecord | Error) {
  let record = initial;
  const lookups = { count: 0 };
  const reader = {
    findVirtualKeyBySecret: async () => {
      lookups.count += 1;
      if (record instanceof Error) throw record;
      return record ? { revokedAt: null, ...record } : null;
    },
  };
  const spend = Object.assign(MemoryInstantEvalProviderSpendChannel.create(), reader);
  return {
    spend,
    lookups,
    setRecord: (next: KeyRecord) => {
      record = next;
    },
  };
}

const STRUCTURAL: KeyRecord = { config: { traceContent: "structural" } };

function secretsOf(environment: Record<string, string>) {
  return SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
}

const CONFIG = {
  classifierBaseUrl: undefined,
  classifierModel: undefined,
  gatewayBaseUrl: undefined,
  globalTokensPerSecond: 300_000,
  tenantTokensPerSecond: 150_000,
  judgeRoutes: undefined,
  judgeRoutePricing: undefined,
  isSaas: true,
  nodeEnvironment: "production",
} as const;

/**
 * The channels the live tier builds, over the global stand-in socket the suite installs, with the
 * key checked as the process does once it has started.
 */
async function built({
  environment,
  gatewayBaseUrl,
  record = STRUCTURAL,
}: {
  environment: Record<string, string>;
  gatewayBaseUrl?: string;
  record?: KeyRecord | Error;
}) {
  const channels = await HttpInstantEvalJudgeChannels.create({
    config: {
      classifierBaseUrl: undefined,
      classifierModel: undefined,
      gatewayBaseUrl,
      globalTokensPerSecond: 300_000,
      tenantTokensPerSecond: 150_000,
      judgeRoutes: undefined,
      judgeRoutePricing: undefined,
      isSaas: true,
      nodeEnvironment: "production",
    },
    secrets: secretsOf(environment),
    bound: { spend: spendHolding(record).spend },
  });
  await channels.gatewayKeyCheck?.verify();
  if (!channels.hostedDecisions) throw new Error("no decisions leg built");
  return { llm: channels.llmJudge, decisions: channels.hostedDecisions };
}

/**
 * Counts the Anthropic calls that reach the gateway, so a skipped leg is told apart from a failed
 * send.
 */
function countAnthropicAtGateway(): { count: number } {
  const sent = { count: 0 };
  agent
    .get(GATEWAY)
    .intercept({ path: "/v1/messages", method: "POST" })
    .reply(200, () => {
      sent.count += 1;
      return { content: [], usage: { input_tokens: 1, output_tokens: 1 } };
    })
    .persist();
  return sent;
}

const classifyRequest = { text: "user: late", questions: [QUESTION], model: "decision-model-a" };

function replyDecisions(origin: string, authorization: { seen?: unknown }) {
  agent
    .get(origin)
    .intercept({ path: "/v1/decisions", method: "POST" })
    .reply(200, (options) => {
      authorization.seen = (options.headers as Record<string, string>).authorization;
      return { answers: [{ type: "predicate", name: "upset", probability: 0.5 }], usage: {} };
    });
}

describe("HttpInstantEvalJudgeChannels.create with a gateway", () => {
  /** @scenario "Both settings and a structural key route every backend leg through the gateway" */
  it("sends one call per leg to the gateway with the virtual key and no provider key", async () => {
    const decisionsAuth: { seen?: unknown } = {};
    replyDecisions(GATEWAY, decisionsAuth);
    let anthropicKey: unknown;
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, (options) => {
        anthropicKey = (options.headers as Record<string, string>)["x-api-key"];
        return {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
          ],
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      });
    const channels = await built({ environment: GATEWAY_ENV, gatewayBaseUrl: GATEWAY });

    await channels.decisions.classify(classifyRequest);
    const answer = await channels.llm.judge(request("anthropic_messages"));

    expect(decisionsAuth.seen).toBe("Bearer vk");
    expect(anthropicKey).toBe("vk");
    expect(answer).toMatchObject({ outcome: "answered" });
    agent.assertNoPendingInterceptors();
  });

  /** @scenario "No gateway setting keeps today's direct calls" */
  it("calls providers directly when neither gateway setting is set", async () => {
    const decisionsAuth: { seen?: unknown } = {};
    replyDecisions("https://api.openai.com", decisionsAuth);
    const channels = await built({ environment: { OPENAI_API_KEY: "platform-openai" } });

    await channels.decisions.classify(classifyRequest);

    expect(decisionsAuth.seen).toBe("Bearer platform-openai");
  });

  /** @scenario "A half-set gateway or a key that is not structural refuses boot" */
  it.each([
    ["the key is missing", { OPENAI_API_KEY: "platform-openai" }, GATEWAY, STRUCTURAL],
    ["the origin is missing", GATEWAY_ENV, undefined, STRUCTURAL],
    [
      "the key is not minted structural",
      GATEWAY_ENV,
      GATEWAY,
      { config: { traceContent: "content" } },
    ],
    [
      "the key has no traceContent set, so it defaults to content",
      GATEWAY_ENV,
      GATEWAY,
      { config: {} },
    ],
    ["the key is unknown to the gateway", GATEWAY_ENV, GATEWAY, null],
    ["the key is revoked", GATEWAY_ENV, GATEWAY, { ...STRUCTURAL, revokedAt: {} }],
  ])("refuses to boot, not to go direct, when %s", async (_name, environment, origin, record) => {
    await expect(built({ environment, gatewayBaseUrl: origin, record })).rejects.toThrow(
      InstantEvalGatewayMisconfiguredError,
    );
  });
});

describe("the gateway key guard", () => {
  /** @scenario "A half-set gateway or a key that is not structural refuses boot" */
  it("refuses boot on a host that does not run the judge", async () => {
    await expect(
      HttpInstantEvalJudgeChannels.create({
        config: { ...CONFIG, gatewayBaseUrl: GATEWAY, isSaas: false },
        secrets: secretsOf(GATEWAY_ENV),
        bound: { spend: spendHolding(STRUCTURAL).spend },
      }),
    ).rejects.toThrow(InstantEvalGatewayMisconfiguredError);
  });

  /** @scenario "The judge starts while the gateway is unreachable, and its gateway legs open once the key reads as structural" */
  it("starts on an unreadable key, an outage, logs it at error and keeps its legs shut", async () => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    const sent = countAnthropicAtGateway();
    const channels = await httpInstantEvalJudgeChannelsOf({
      config: { ...CONFIG, gatewayBaseUrl: GATEWAY },
      secrets: secretsOf(GATEWAY_ENV),
      bound: { spend: spendHolding(new RangeError("down")).spend },
      logger,
    });

    await expect(channels.gatewayKeyCheck?.verify()).resolves.toBeUndefined();
    const answer = await channels.llmJudge.judge(request("anthropic_messages"));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: "RangeError", errorMessage: "down" }),
      expect.stringContaining("could not be read"),
    );
    expect(answer).toMatchObject({ outcome: "skipped", reason: "classifier_provider_unavailable" });
    expect(sent.count).toBe(0);
  });

  /** @scenario "A key lookup that never answers is unreadable, so it cannot hold up start" */
  it("reads a lookup that does not answer within its deadline as unreadable, and starts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const logger = { warn: vi.fn(), error: vi.fn() };
      const sent = countAnthropicAtGateway();
      const spend = Object.assign(MemoryInstantEvalProviderSpendChannel.create(), {
        findVirtualKeyBySecret: () => new Promise<never>(() => void 0),
      });
      const channels = await httpInstantEvalJudgeChannelsOf({
        config: { ...CONFIG, gatewayBaseUrl: GATEWAY },
        secrets: secretsOf(GATEWAY_ENV),
        bound: { spend },
        logger,
      });

      const started = channels.gatewayKeyCheck?.verify();
      await vi.advanceTimersByTimeAsync(INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS);
      await expect(started).resolves.toBeUndefined();
      const answer = await channels.llmJudge.judge(request("anthropic_messages"));

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errorClass: "InstantEvalGatewayKeyReadTimeoutError" }),
        expect.stringContaining("could not be read"),
      );
      expect(answer).toMatchObject({
        outcome: "skipped",
        reason: "classifier_provider_unavailable",
      });
      expect(sent.count).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario "A half-set gateway or a key that is not structural refuses boot" */
  it("reports a bad key as not structural, not as an outage", async () => {
    await expect(
      built({ environment: GATEWAY_ENV, gatewayBaseUrl: GATEWAY, record: null }),
    ).rejects.toMatchObject({ problem: "key_not_structural" });
  });

  /** @scenario "The key is read again while the judge runs" */
  it("stops sending when the key is later changed to content, and reads it once a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const held = spendHolding(STRUCTURAL);
      const channels = await HttpInstantEvalJudgeChannels.create({
        config: { ...CONFIG, gatewayBaseUrl: GATEWAY },
        secrets: secretsOf(GATEWAY_ENV),
        bound: { spend: held.spend },
      });
      await channels.gatewayKeyCheck?.verify();
      agent
        .get(GATEWAY)
        .intercept({ path: "/v1/messages", method: "POST" })
        .reply(200, {
          content: [
            { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
          ],
          usage: { input_tokens: 1, output_tokens: 1 },
        })
        .times(2);
      if (!channels.hostedDecisions) throw new Error("no decisions leg built");

      const first = await channels.llmJudge.judge(request("anthropic_messages"));
      vi.setSystemTime(Date.now() + 30_000);
      const second = await channels.llmJudge.judge(request("anthropic_messages"));
      held.setRecord({ config: { traceContent: "content" } });
      vi.setSystemTime(Date.now() + 31_000);
      const third = await channels.llmJudge.judge(request("anthropic_messages"));

      expect(first).toMatchObject({ outcome: "answered" });
      expect(second).toMatchObject({ outcome: "answered" });
      expect(third).toMatchObject({
        outcome: "skipped",
        reason: "classifier_provider_unavailable",
      });
      const decisions = await channels.hostedDecisions.classify(classifyRequest);

      expect(decisions).toMatchObject({ skippedReason: "classifier_provider_unavailable" });
      expect(held.lookups.count).toBe(2);
      agent.assertNoPendingInterceptors();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a gateway refusal", () => {
  const configured = () => built({ environment: GATEWAY_ENV, gatewayBaseUrl: GATEWAY });

  /** @scenario "A gateway failure is a skip, and the leg timeout still applies" */
  it.each([
    [402, { error: { type: "budget_exceeded" } }, "classifier_rate_limited"],
    [402, { error: { type: "other" } }, "classifier_provider_unavailable"],
    [401, { error: { type: "invalid_api_key" } }, "classifier_provider_unavailable"],
    [403, {}, "classifier_provider_unavailable"],
    [503, {}, "classifier_provider_unavailable"],
  ])(
    "reads a %i on the LLM leg as %s, never a customer key problem",
    async (status, body, reason) => {
      agent.get(GATEWAY).intercept({ path: "/v1/messages", method: "POST" }).reply(status, body);

      const answer = await (await configured()).llm.judge(request("anthropic_messages"));

      expect(answer).toMatchObject({ outcome: "skipped", reason });
    },
  );

  /** @scenario "A refused gateway key is logged at error" */
  it.each([401, 402, 403])("logs a gateway %i at error, naming the gateway key", async (status) => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    agent.get(GATEWAY).intercept({ path: "/v1/messages", method: "POST" }).reply(status, {});
    const channel = HttpInstantEvalLlmJudgeChannel.create({
      keys: { anthropic_messages: "vk" },
      gatewayBaseUrl: GATEWAY,
      dispatcher: agent,
      logger,
    });

    await channel.judge(request("anthropic_messages"));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ status }),
      expect.stringContaining("gateway key"),
    );
  });

  /** @scenario "A refused gateway key is logged at error" */
  it.each([401, 402, 403])(
    "logs a gateway %i on the decisions leg at error too",
    async (status) => {
      const logger = { warn: vi.fn(), error: vi.fn() };
      agent.get(GATEWAY).intercept({ path: "/v1/decisions", method: "POST" }).reply(status, {});
      const channel = HttpInstantEvalHostedDecisionsChannel.create({
        apiKey: "vk",
        gatewayBaseUrl: GATEWAY,
        dispatcher: agent,
        logger,
      });

      await channel.classify(classifyRequest);

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ status }),
        expect.stringContaining("gateway key"),
      );
    },
  );

  /** @scenario "A gateway failure is a skip, and the leg timeout still applies" */
  it.each([
    [402, { error: { type: "budget_exceeded" } }, "classifier_rate_limited"],
    [401, {}, "classifier_provider_unavailable"],
    [503, {}, "classifier_provider_unavailable"],
  ])("reads a %i on the decisions leg as %s", async (status, body, reason) => {
    agent.get(GATEWAY).intercept({ path: "/v1/decisions", method: "POST" }).reply(status, body);

    const judgement = await (await configured()).decisions.classify(classifyRequest);

    expect(judgement).toMatchObject({ skippedReason: reason });
  });

  /** @scenario "A gateway failure is a skip, and the leg timeout still applies" */
  it("skips a gateway that answers after the leg's timeout", async () => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, {})
      .delay(500);
    const startedAt = Date.now();

    const answer = await (
      await configured()
    ).llm.judge({
      ...request("anthropic_messages"),
      timeoutMs: 50,
    });

    expect(answer).toMatchObject({ outcome: "skipped", reason: "classifier_provider_unavailable" });
    expect(Date.now() - startedAt).toBeLessThan(400);
  });

  /** @scenario "A gateway redirect is never followed" */
  it("does not follow a redirect with the virtual key", async () => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(307, "", { headers: { location: "http://elsewhere.example.com/v1/messages" } });
    let followed = false;
    agent
      .get("http://elsewhere.example.com")
      .intercept({ path: "/v1/messages", method: "POST" })
      .reply(200, () => {
        followed = true;
        return {};
      });

    const answer = await (await configured()).llm.judge(request("anthropic_messages"));

    expect(answer).toMatchObject({ outcome: "skipped", reason: "classifier_provider_unavailable" });
    expect(followed).toBe(false);
  });
});

const GEMINI_ANSWER = {
  answers: { upset: { type: "noul", noul: 0.8, confidence: 0.8 } },
  usage: { total_input_tokens: 1234, total_tokens: 1234 },
};

describe("a Gemini decisions model through the gateway", () => {
  const geminiRequest = { ...classifyRequest, model: "gemini-decision-2" };
  const channel = (gatewayBaseUrl?: string) =>
    HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "vk",
      ...(gatewayBaseUrl ? { gatewayBaseUrl } : {}),
      dispatcher: agent,
    });

  /** @scenario "The Gemini decisions wire is posted to the gateway's Gemini surface" */
  it("posts the model, input and questions to /v1beta/decisions with the key in x-goog-api-key", async () => {
    let headers: Record<string, string> = {};
    let body: Record<string, unknown> = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1beta/decisions", method: "POST" })
      .reply(200, (options) => {
        headers = options.headers as Record<string, string>;
        body = JSON.parse(typeof options.body === "string" ? options.body : "{}");
        return GEMINI_ANSWER;
      });

    const judgement = await channel(GATEWAY).classify(geminiRequest);

    expect(headers["x-goog-api-key"]).toBe("vk");
    expect(headers.authorization).toBeUndefined();
    expect(body).toMatchObject({
      model: "gemini-decision-2",
      input: "user: late",
      questions: { upset: { type: "noul" } },
    });
    expect(judgement.verdicts).toEqual([{ questionId: "upset", probability: 0.8 }]);
    expect(judgement.inputTokens).toBe(1234);
    agent.assertNoPendingInterceptors();
  });

  /** @scenario "A gateway error on the Gemini surface is a skip" */
  it.each([
    [402, { error: { type: "budget_exceeded" } }, "classifier_rate_limited"],
    [401, {}, "classifier_provider_unavailable"],
    [404, { error: { type: "model_not_recognized" } }, "classifier_failed"],
    [503, {}, "classifier_provider_unavailable"],
  ])("reads a gateway %i as %s", async (status, replyBody, reason) => {
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1beta/decisions", method: "POST" })
      .reply(status, replyBody);

    const judgement = await channel(GATEWAY).classify(geminiRequest);

    expect(judgement).toMatchObject({ skippedReason: reason });
  });

  /** @scenario "A Gemini decisions backend without the gateway refuses boot" */
  it("calls nothing when the gateway is not configured", async () => {
    const judgement = await channel().classify(geminiRequest);

    expect(judgement).toMatchObject({ skippedReason: "classifier_not_configured" });
  });

  it("keeps the OpenAI wire for any other decisions model", async () => {
    const decisionsAuth: { seen?: unknown } = {};
    replyDecisions(GATEWAY, decisionsAuth);

    await channel(GATEWAY).classify(classifyRequest);

    expect(decisionsAuth.seen).toBe("Bearer vk");
  });
});
