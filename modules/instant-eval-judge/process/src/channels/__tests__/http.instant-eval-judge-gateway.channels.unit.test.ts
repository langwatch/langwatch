/**
 * The router's backend legs through the LangWatch gateway: one virtual key, the gateway's own
 * path and auth header per surface, and today's direct calls when either setting is missing.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged = { warn: vi.fn(), error: vi.fn() };

import { InstantEvalJudgeModule } from "../../app/instant-eval-judge.app.ts";
import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import {
  gatewayLegsOf,
  HttpInstantEvalJudgeChannels,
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

/** The channels the live tier builds, over the global stand-in socket the suite installs. */
async function built({
  environment,
  gatewayBaseUrl,
  gatewayTraceContent,
}: {
  environment: Record<string, string>;
  gatewayBaseUrl?: string;
  gatewayTraceContent?: "structural";
}) {
  const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  const channels = await HttpInstantEvalJudgeChannels.create({
    config: {
      classifierBaseUrl: undefined,
      classifierModel: undefined,
      gatewayBaseUrl,
      gatewayTraceContent,
      globalTokensPerSecond: 300_000,
      tenantTokensPerSecond: 150_000,
      judgeRoutes: undefined,
      judgeRoutePricing: undefined,
      isSaas: true,
      nodeEnvironment: "production",
    },
    secrets,
    bound: { spend: MemoryInstantEvalProviderSpendChannel.create() },
  });
  if (!channels.hostedDecisions) throw new Error("no decisions leg built");
  return { llm: channels.llmJudge, decisions: channels.hostedDecisions };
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
    const channels = await built({
      environment: GATEWAY_ENV,
      gatewayBaseUrl: GATEWAY,
      gatewayTraceContent: "structural",
    });

    await channels.decisions.classify(classifyRequest);
    const answer = await channels.llm.judge(request("anthropic_messages"));

    expect(decisionsAuth.seen).toBe("Bearer vk");
    expect(anthropicKey).toBe("vk");
    expect(answer).toMatchObject({ outcome: "answered" });
    agent.assertNoPendingInterceptors();
  });

  /** @scenario "A gateway key not confirmed structural is refused" */
  it("keeps the direct provider calls when the key is not confirmed structural", async () => {
    const decisionsAuth: { seen?: unknown } = {};
    replyDecisions("https://api.openai.com", decisionsAuth);
    const channels = await built({ environment: GATEWAY_ENV, gatewayBaseUrl: GATEWAY });

    await channels.decisions.classify(classifyRequest);

    expect(decisionsAuth.seen).toBe("Bearer platform-openai");
  });
});

describe("gatewayLegsOf", () => {
  const legsFor = ({
    key,
    baseUrl,
    trace,
    isCloud = true,
  }: {
    key?: string;
    baseUrl?: string;
    trace?: "structural";
    isCloud?: boolean;
  }) => {
    const secrets = SecretsResolver.over(
      SecretsChain.start({
        environment: key ? { INSTANT_EVAL_GATEWAY_API_KEY: key } : {},
      }).withEnv(),
    ).scopeTo("instant-eval-judge", Object.values(InstantEvalJudgeModule.secrets));
    return gatewayLegsOf({
      config: { gatewayBaseUrl: baseUrl, gatewayTraceContent: trace },
      secrets,
      cloudKey: (apiKey) => cloudClassifierKeyOf({ isCloud, apiKey }),
      logger: logged,
    });
  };

  /** @scenario "Either setting missing keeps today's direct calls" */
  it.each([
    [
      "the origin is missing",
      { key: "vk", trace: "structural" as const },
      "INSTANT_EVAL_GATEWAY_BASE_URL",
    ],
    [
      "the key is missing",
      { baseUrl: GATEWAY, trace: "structural" as const },
      "INSTANT_EVAL_GATEWAY_API_KEY",
    ],
  ])(
    "builds no legs and warns, naming the missing setting, when %s",
    async (_name, set, missing) => {
      const legs = await legsFor(set);

      expect(legs).toBeUndefined();
      expect(logged.warn).toHaveBeenCalledWith(
        expect.objectContaining({ missing }),
        expect.any(String),
      );
      expect(JSON.stringify(logged.warn.mock.calls)).not.toContain("vk");
    },
  );

  /** @scenario "A gateway key not confirmed structural is refused" */
  it("builds no legs and logs an error when the key is not confirmed structural", async () => {
    const legs = await legsFor({ key: "vk", baseUrl: GATEWAY });

    expect(legs).toBeUndefined();
    expect(logged.error).toHaveBeenCalledWith(
      expect.objectContaining({ missing: "INSTANT_EVAL_GATEWAY_TRACE_CONTENT" }),
      expect.any(String),
    );
  });

  it("builds no legs and warns when the key is set on a host that does not run the judge", async () => {
    const legs = await legsFor({
      key: "vk",
      baseUrl: GATEWAY,
      trace: "structural",
      isCloud: false,
    });

    expect(legs).toBeUndefined();
    expect(logged.warn).toHaveBeenCalledOnce();
  });

  it("builds both legs when origin, key and confirmation are all set", async () => {
    const legs = await legsFor({ key: "vk", baseUrl: GATEWAY, trace: "structural" });

    expect(legs?.hostedDecisions).toBeDefined();
    expect(legs?.llmJudge.isConfigured("gemini_generate_content")).toBe(true);
  });
});

describe("a gateway refusal", () => {
  const configured = () =>
    built({
      environment: GATEWAY_ENV,
      gatewayBaseUrl: GATEWAY,
      gatewayTraceContent: "structural",
    });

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
