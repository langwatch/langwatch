/**
 * The router's backend legs through the LangWatch gateway: one virtual key, the gateway's own
 * path and auth header per surface, and today's direct calls when either setting is missing.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import {
  type InstantEvalJudgeServerConfig,
  isLangWatchJudgeHost,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createTestLogger } from "@langwatch/test-harness";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstantEvalJudgeModule } from "../../app/instant-eval-judge.app.ts";
import { INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS } from "../../rules/instant-eval-gateway-key.rules.ts";
import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { HttpInstantEvalGatewayLegs } from "../http/http.instant-eval-gateway-legs.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalJudgeChannels } from "../http/http.instant-eval-judge.channels.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../memory/memory.instant-eval-hosted-switches.channel.ts";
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
      isRetryable: true,
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});

describe("HttpInstantEvalHostedDecisionsChannel through the gateway", () => {
  /** @scenario "A System One backend is asked through the gateway's own route" */
  it("sends a System One model to /v1/systemone and reads its probability and tokens", async () => {
    let sent: { authorization?: unknown; body?: Record<string, unknown> } = {};
    agent
      .get(GATEWAY)
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(200, (options) => {
        sent = {
          authorization: (options.headers as Record<string, string>).authorization,
          body: JSON.parse(options.body as string) as Record<string, unknown>,
        };
        return {
          answers: { upset: { type: "noul", noul: 0.12 } },
          usage: { input_tokens: 90, output_tokens: 0 },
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
      model: "azure/decision-model-a",
      isSystemOne: true,
    });

    expect(judgement).toMatchObject({
      verdicts: [{ questionId: "upset", probability: 0.12 }],
      inputTokens: 90,
    });
    expect(sent.authorization).toBe("Bearer vk");
    expect(sent.body).toMatchObject({ model: "azure/decision-model-a", state: "user: late" });
    expect(sent.body).not.toHaveProperty("prompt_cache_options");
  });

  /** @scenario "A System One backend is asked through the gateway's own route" */
  it("sends a System One model nowhere without a gateway", async () => {
    const channel = HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: "lw-decisions",
      dispatcher: agent,
    });

    await expect(
      channel.classify({
        text: "user: late",
        questions: [QUESTION],
        model: "azure/decision-model-a",
        isSystemOne: true,
      }),
    ).resolves.toMatchObject({ skippedReason: "classifier_not_configured" });
  });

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
  openAiBaseUrl: undefined,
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
      openAiBaseUrl: undefined,
      isSaas: true,
      nodeEnvironment: "production",
    },
    secrets: secretsOf(environment),
    bound: {
      spend: spendHolding(record).spend,
      flags: MemoryInstantEvalHostedSwitchesChannel.create(),
    },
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
    replyDecisions("https://eu.api.openai.com", decisionsAuth);
    const channels = await built({ environment: { OPENAI_API_KEY: "platform-openai" } });

    await channels.decisions.classify(classifyRequest);

    expect(decisionsAuth.seen).toBe("Bearer platform-openai");
  });
});

const WIRES = ["anthropic_messages", "openai_responses", "gemini_generate_content"] as const;

/**
 * Counts every request that leaves the process, to the gateway or any provider, so a leg that
 * skips is told apart from one that sent and failed. The gateway's /v1/messages answers a verdict.
 */
function countEverySend(): { count: number } {
  const sent = { count: 0 };
  agent
    .get(GATEWAY)
    .intercept({ path: "/v1/messages", method: "POST" })
    .reply(200, () => {
      sent.count += 1;
      return {
        content: [
          { type: "tool_use", name: "evaluation", input: { reasoning: "r", result: true } },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    })
    .persist();
  const origins = [
    GATEWAY,
    "https://api.anthropic.com",
    "https://api.openai.com",
    "https://generativelanguage.googleapis.com",
  ];
  for (const origin of origins) {
    agent
      .get(origin)
      .intercept({ path: () => true, method: "POST" })
      .reply(500, () => {
        sent.count += 1;
        return {};
      })
      .persist();
  }
  return sent;
}

/**
 * The gateway legs as the live channels build them, logging to `logger` so a suite reads what was
 * said, shaped like the channels the module is handed.
 */
async function legsWithLogger({
  config,
  secrets,
  bound,
  logger,
}: {
  config: InstantEvalJudgeServerConfig;
  secrets: ReturnType<typeof secretsOf>;
  bound: { spend: Parameters<typeof HttpInstantEvalGatewayLegs.create>[0]["gateway"] };
  logger: Parameters<typeof HttpInstantEvalGatewayLegs.create>[0]["logger"];
}) {
  const isCloud = isLangWatchJudgeHost(config);
  const legs = await HttpInstantEvalGatewayLegs.create({
    config,
    secrets,
    cloudKey: (apiKey) => cloudClassifierKeyOf({ isCloud, apiKey }),
    gateway: bound.spend,
    logger,
  });
  if (legs.outcome !== "gateway") throw new Error("the gateway legs were not built");
  return {
    llmJudge: legs.llmJudge,
    hostedDecisions: legs.hostedDecisions,
    gatewayKeyCheck: legs.keyCheck,
  };
}

/** The live channels as the process builds and starts them, with the key read once at start. */
async function started(
  options: {
    environment?: Record<string, string>;
    /** Given as undefined, the origin is unset; left out, it is the gateway's. */
    gatewayBaseUrl?: string | undefined;
    isSaas?: boolean;
    record?: KeyRecord | Error;
  } = {},
) {
  const { environment = GATEWAY_ENV, isSaas = true, record = STRUCTURAL } = options;
  const gatewayBaseUrl = "gatewayBaseUrl" in options ? options.gatewayBaseUrl : GATEWAY;
  const logger = { warn: vi.fn(), error: vi.fn() };
  const held = spendHolding(record);
  const channels = await legsWithLogger({
    config: { ...CONFIG, gatewayBaseUrl, isSaas },
    secrets: secretsOf(environment),
    bound: { spend: held.spend },
    logger,
  });
  await channels.gatewayKeyCheck?.verify();
  return { channels, logger, held };
}

/** Asks every routed leg once: each must skip as unavailable. */
async function expectEveryLegShut(channels: Awaited<ReturnType<typeof started>>["channels"]) {
  for (const wire of WIRES) {
    await expect(channels.llmJudge.judge(request(wire))).resolves.toMatchObject({
      outcome: "skipped",
      reason: "classifier_provider_unavailable",
    });
  }
  await expect(channels.hostedDecisions?.classify(classifyRequest)).resolves.toMatchObject({
    skippedReason: "classifier_provider_unavailable",
  });
}

describe("a gateway the settings cannot honour", () => {
  /** @scenario "The app starts with a half-set gateway config and its gateway legs stay shut" */
  it.each([
    [
      "only the origin is set",
      { OPENAI_API_KEY: "platform-openai", ANTHROPIC_API_KEY: "a" },
      GATEWAY,
    ],
    ["only the key is set", GATEWAY_ENV, undefined],
  ])(
    "starts when %s, logs half_set and never opens its legs",
    async (_name, environment, origin) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const sent = countEverySend();
        const { channels, logger, held } = await started({ environment, gatewayBaseUrl: origin });

        expect(logger.error).toHaveBeenCalledOnce();
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ problem: "half_set" }),
          expect.stringContaining("set both INSTANT_EVAL_GATEWAY_BASE_URL"),
        );
        expect(channels.gatewayKeyCheck).toBeUndefined();
        await expectEveryLegShut(channels);
        vi.setSystemTime(Date.now() + 61_000);
        await expectEveryLegShut(channels);
        expect(sent.count).toBe(0);
        expect(held.lookups.count).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  /** @scenario "The app starts with a plaintext gateway origin and its gateway legs stay shut" */
  it.each([
    ["a plaintext origin", "http://gateway.example.com"],
    ["an origin that is not a URL", "gateway.example.com"],
  ])("starts on %s, logs base_url_not_https and keeps its legs shut", async (_name, origin) => {
    const sent = countEverySend();
    const { channels, logger, held } = await started({ gatewayBaseUrl: origin });

    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ problem: "base_url_not_https" }),
      expect.stringContaining("travel in clear"),
    );
    await expectEveryLegShut(channels);
    expect(sent.count).toBe(0);
    expect(held.lookups.count).toBe(0);
  });

  /** @scenario "The app starts with the gateway set on a host that does not run the judge, and its gateway legs stay shut" */
  it("starts on a host that does not run the judge, logs not_a_judging_host and keeps its legs shut", async () => {
    const sent = countEverySend();
    const { channels, logger } = await started({ isSaas: false });

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ problem: "not_a_judging_host" }),
      expect.stringContaining("does not run the judge"),
    );
    await expectEveryLegShut(channels);
    expect(sent.count).toBe(0);
  });

  /** @scenario "The app starts with a non-structural key and its gateway legs stay shut until a re-read finds it structural" */
  it.each([
    ["is not minted structural", { config: { traceContent: "content" } }],
    ["has no traceContent set, so it defaults to content", { config: {} }],
    ["is unknown to the gateway", null],
    ["is revoked", { ...STRUCTURAL, revokedAt: {} }],
  ])(
    "starts when the key %s, logs key_not_structural, and opens once a re-read finds it structural",
    async (_name, record) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const sent = countEverySend();
        const { channels, logger, held } = await started({ record });

        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ problem: "key_not_structural" }),
          expect.stringContaining("its legs skip"),
        );
        await expectEveryLegShut(channels);
        expect(sent.count).toBe(0);
        held.setRecord(STRUCTURAL);
        vi.setSystemTime(Date.now() + 61_000);
        const reopened = await channels.llmJudge.judge(request("anthropic_messages"));

        expect(reopened).toMatchObject({ outcome: "answered" });
        expect(sent.count).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe("the gateway key guard", () => {
  /** @scenario "The judge starts while the gateway is unreachable, and its gateway legs open once the key reads as structural" */
  it("starts on an unreadable key, an outage, logs it at error and keeps its legs shut", async () => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    const sent = countAnthropicAtGateway();
    const channels = await legsWithLogger({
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
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ problem: "key_unreadable" }),
      expect.any(String),
    );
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
      const channels = await legsWithLogger({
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

  /** @scenario "The app starts with a non-structural key and its gateway legs stay shut until a re-read finds it structural" */
  it("reports a bad key as not structural, not as an outage", async () => {
    const { logger } = await started({ record: null });

    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ problem: "key_not_structural" }),
      expect.not.stringContaining("could not be read"),
    );
  });

  /** @scenario "The key is read again while the judge runs" */
  it("stops sending when the key is later changed to content, and reads it once a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const held = spendHolding(STRUCTURAL);
      const channels = await HttpInstantEvalJudgeChannels.create({
        config: { ...CONFIG, gatewayBaseUrl: GATEWAY },
        secrets: secretsOf(GATEWAY_ENV),
        bound: { spend: held.spend, flags: MemoryInstantEvalHostedSwitchesChannel.create() },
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
    [402, { error: { type: "budget_exceeded" } }, "classifier_hosted_limit_reached"],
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
  it.each([401, 403])("logs a gateway %i at error, naming the gateway key", async (status) => {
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
      expect.stringContaining("gateway key was refused by the gateway"),
    );
  });

  /** @scenario "A refused gateway key is logged at error" */
  it.each([401, 403])("logs a gateway %i on the decisions leg at error too", async (status) => {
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
      expect.stringContaining("gateway key was refused by the gateway"),
    );
  });

  /** @scenario "A provider's payment refusal is not logged as a refused gateway key" */
  it.each([
    ["/v1/messages", {}],
    ["/v1/messages", { error: { type: "insufficient_credit", code: "2308" } }],
    ["/v1/decisions", {}],
    ["/v1/decisions", { error: { type: "insufficient_credit", code: "2308" } }],
  ])("logs a provider's 402 on %s (%j) as the provider's account", async (path, body) => {
    const { logger, lines } = createTestLogger();
    agent.get(GATEWAY).intercept({ path, method: "POST" }).reply(402, body);
    const settings = { gatewayBaseUrl: GATEWAY, dispatcher: agent, logger };

    if (path === "/v1/messages") {
      const channel = HttpInstantEvalLlmJudgeChannel.create({
        keys: { anthropic_messages: "vk" },
        ...settings,
      });
      await channel.judge(request("anthropic_messages"));
    } else {
      const channel = HttpInstantEvalHostedDecisionsChannel.create({ apiKey: "vk", ...settings });
      await channel.classify(classifyRequest);
    }

    expect(lines.findLine("error", "model provider refused LangWatch's account")).toMatchObject({
      status: 402,
    });
    expect(lines.findLine("error", "key was refused")).toBeUndefined();
    expect(lines.findLine("error", "own budget")).toBeUndefined();
  });

  /** @scenario "LangWatch's own spent gateway budget is told apart from a busy model" */
  it.each(["/v1/messages", "/v1/decisions"])("logs a spent budget on %s at error", async (path) => {
    const logger = { warn: vi.fn(), error: vi.fn() };
    agent
      .get(GATEWAY)
      .intercept({ path, method: "POST" })
      .reply(402, { error: { type: "budget_exceeded" } });
    const settings = { gatewayBaseUrl: GATEWAY, dispatcher: agent, logger };

    if (path === "/v1/messages") {
      const channel = HttpInstantEvalLlmJudgeChannel.create({
        keys: { anthropic_messages: "vk" },
        ...settings,
      });
      await channel.judge(request("anthropic_messages"));
    } else {
      const channel = HttpInstantEvalHostedDecisionsChannel.create({ apiKey: "vk", ...settings });
      await channel.classify(classifyRequest);
    }

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ status: 402 }),
      expect.stringContaining("gateway key reached LangWatch's own budget"),
    );
  });

  /** @scenario "A gateway failure is a skip, and the leg timeout still applies" */
  it.each([
    [402, { error: { type: "budget_exceeded" } }, "classifier_hosted_limit_reached"],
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
    [402, { error: { type: "budget_exceeded" } }, "classifier_hosted_limit_reached"],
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

  /** @scenario "A Gemini decisions backend without the gateway starts with that leg shut" */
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
