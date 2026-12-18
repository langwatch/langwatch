/**
 * The judge boots with the gateway configured and reads the gateway key only once the process has
 * started. The bound gateway here is the process's own feature-API reference, which refuses every
 * call while the process is constructing, as it does in production.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gateway.feature
 * @vitest-environment node
 */
import { GatewayApi, type GatewayPresentedVirtualKey } from "@langwatch/gateway-contract";
import { LocalFeatureApis, ResourceScope } from "@langwatch/process";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { httpInstantEvalJudgeChannelsOf } from "../../channels/http/http.instant-eval-judge.channels.ts";
import { MemoryInstantEvalJudgeRepositories } from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const GATEWAY = "https://gateway.example.com";
const QUESTION = { id: "upset", kind: "boolean", instructions: "Is the user upset?" } as const;
const ENVIRONMENT = {
  INSTANT_EVAL_GATEWAY_API_KEY: "vk",
  JEV_API_KEY: "jev-key",
  OPENAI_API_KEY: "platform-openai",
  ANTHROPIC_API_KEY: "platform-anthropic",
};
const CONFIG = {
  classifierBaseUrl: undefined,
  classifierModel: undefined,
  gatewayBaseUrl: GATEWAY,
  globalTokensPerSecond: 300_000,
  tenantTokensPerSecond: 150_000,
  judgeRoutes: undefined,
  judgeRoutePricing: undefined,
  isSaas: true,
  nodeEnvironment: "production",
} as const;

const MINTED_AT = Temporal.Instant.from("2026-12-01T00:00:00Z");

/** The judge's key as the gateway finds it by its secret, minted with `traceContent`. */
function presentedKey(traceContent: "structural" | "content"): GatewayPresentedVirtualKey {
  return {
    id: "vk_judge",
    organizationId: "org_1",
    name: "Instant Evals judge",
    description: null,
    status: "ACTIVE",
    purpose: "USER",
    externalId: null,
    metadata: {},
    disabledAt: null,
    disabledReason: null,
    expiresAt: null,
    hashedSecret: "hashed",
    displayPrefix: "lw_vk_",
    principalUserId: null,
    traceProjectId: null,
    config: { traceContent },
    revision: 1n,
    previousHashedSecret: null,
    previousSecretValidUntil: null,
    revokedAt: null,
    revokedById: null,
    createdAt: MINTED_AT,
    updatedAt: MINTED_AT,
    createdById: "user_1",
    lastUsedAt: null,
    routingPolicyId: null,
    routingMode: "NONE",
    scopes: [],
    principalUser: null,
    routingPolicy: null,
    presentedPreviousSecret: false,
  };
}

const STRUCTURAL = presentedKey("structural");

let agent: MockAgent;
let previous: Dispatcher;

beforeEach(() => {
  previous = getGlobalDispatcher();
  agent = new MockAgent();
  agent.disableNetConnect();
  setGlobalDispatcher(agent);
});

afterEach(async () => {
  setGlobalDispatcher(previous);
  await agent.close();
});

/**
 * Boots the judge as the process does: channels and module are built while the feature APIs are
 * constructing; `start` marks them ready and starts the services the module registered.
 */
async function boot(
  initial: GatewayPresentedVirtualKey | Error,
  {
    environment = ENVIRONMENT,
    config = CONFIG,
  }: {
    environment?: Record<string, string>;
    config?:
      | typeof CONFIG
      | (Omit<typeof CONFIG, "gatewayBaseUrl"> & { gatewayBaseUrl: undefined });
  } = {},
) {
  const lookups = { count: 0 };
  let answer = initial;
  const apis = new LocalFeatureApis();
  apis.declare(GatewayApi);
  apis.bind(
    GatewayApi,
    createApiFixture<GatewayApi>({
      findVirtualKeyBySecret: async () => {
        lookups.count += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    }),
  );
  const logger = { warn: vi.fn(), error: vi.fn() };
  const resources = new ResourceScope();
  const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  const channels = await httpInstantEvalJudgeChannelsOf({
    config,
    secrets,
    bound: { spend: apis.reference(GatewayApi) },
    logger,
  });
  await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: MemoryInstantEvalJudgeRepositories.create(),
    channels,
    config,
    resources,
    secrets,
  });
  const services = resources.sealServices();
  return {
    channels,
    lookups,
    logger,
    answerWith: (next: GatewayPresentedVirtualKey | Error) => {
      answer = next;
    },
    services,
    start: async () => {
      apis.ready();
      for (const service of services) await service.start();
    },
  };
}

const anthropicRequest = {
  wire: "anthropic_messages",
  model: "llm-model-a",
  job: "search",
  question: QUESTION,
  text: "user: late",
  timeoutMs: 1_000,
} as const;

/**
 * Answers one Anthropic call at the gateway, counting the requests that reach it, so a leg that
 * skips is told apart from one that sent and failed (both read as the same skip).
 */
function replyAnthropic(): { count: number } {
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
    });
  return sent;
}

describe("the judge with the gateway configured, on the process's own gateway reference", () => {
  /** @scenario "The judge boots with the gateway configured, and checks the key once it has started" */
  it("gets past construction without reading the key", async () => {
    const booted = await boot(STRUCTURAL);

    expect(booted.lookups.count).toBe(0);
    expect(booted.services.map((service) => service.name)).toContain(
      "instant-eval-gateway-key-check",
    );
  });

  /** @scenario "The judge boots with the gateway configured, and checks the key once it has started" */
  it("skips every gateway leg until the first check after start, then sends", async () => {
    const booted = await boot(STRUCTURAL);
    const sent = replyAnthropic();

    const beforeStart = await booted.channels.llmJudge.judge(anthropicRequest);
    expect(beforeStart).toMatchObject({
      outcome: "skipped",
      reason: "classifier_provider_unavailable",
    });
    expect(sent.count).toBe(0);
    expect(booted.lookups.count).toBe(0);

    await booted.start();
    expect(booted.lookups.count).toBe(1);
    const afterStart = await booted.channels.llmJudge.judge(anthropicRequest);

    expect(afterStart).toMatchObject({ outcome: "answered" });
    expect(sent.count).toBe(1);
    expect(booted.lookups.count).toBe(1);
    agent.assertNoPendingInterceptors();
  });

  /** @scenario "The app starts with a non-structural key and its gateway legs stay shut until a re-read finds it structural" */
  it("starts on a key that is not structural, keeps its legs shut, and opens once it is", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const booted = await boot(presentedKey("content"));
      const sent = replyAnthropic();

      await expect(booted.start()).resolves.toBeUndefined();
      expect(booted.logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ problem: "key_not_structural" }),
        expect.stringContaining("not traceContent structural"),
      );
      const whileBad = await booted.channels.llmJudge.judge(anthropicRequest);
      expect(whileBad).toMatchObject({ outcome: "skipped" });
      expect(sent.count).toBe(0);
      booted.answerWith(STRUCTURAL);
      vi.setSystemTime(Date.now() + 61_000);
      const afterReRead = await booted.channels.llmJudge.judge(anthropicRequest);

      expect(afterReRead).toMatchObject({ outcome: "answered" });
      expect(sent.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario "The app starts with a half-set gateway config and its gateway legs stay shut" */
  it("starts with only the key set, logs half_set, and its legs stay shut", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const booted = await boot(STRUCTURAL, { config: { ...CONFIG, gatewayBaseUrl: undefined } });
      const sent = replyAnthropic();

      await expect(booted.start()).resolves.toBeUndefined();
      expect(booted.services.map((service) => service.name)).not.toContain(
        "instant-eval-gateway-key-check",
      );
      expect(booted.logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ problem: "half_set" }),
        expect.any(String),
      );
      const answer = await booted.channels.llmJudge.judge(anthropicRequest);
      vi.setSystemTime(Date.now() + 61_000);
      const aMinuteLater = await booted.channels.llmJudge.judge(anthropicRequest);

      expect(answer).toMatchObject({
        outcome: "skipped",
        reason: "classifier_provider_unavailable",
      });
      expect(aMinuteLater).toMatchObject({ outcome: "skipped" });
      expect(sent.count).toBe(0);
      expect(booted.lookups.count).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /** @scenario "The judge starts while the gateway is unreachable, and its gateway legs open once the key reads as structural" */
  it("starts on an unreadable key, skips its legs, and sends once a re-read finds it structural", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const booted = await boot(new RangeError("gateway down"));
      const sent = replyAnthropic();

      await expect(booted.start()).resolves.toBeUndefined();
      expect(booted.logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ errorClass: "RangeError" }),
        expect.stringContaining("could not be read"),
      );
      const whileDown = await booted.channels.llmJudge.judge(anthropicRequest);
      expect(sent.count).toBe(0);
      booted.answerWith(STRUCTURAL);
      vi.setSystemTime(Date.now() + 61_000);
      const afterReRead = await booted.channels.llmJudge.judge(anthropicRequest);

      expect(whileDown).toMatchObject({
        outcome: "skipped",
        reason: "classifier_provider_unavailable",
      });
      expect(afterReRead).toMatchObject({ outcome: "answered" });
      expect(sent.count).toBe(1);
      expect(booted.lookups.count).toBe(2);
      agent.assertNoPendingInterceptors();
    } finally {
      vi.useRealTimers();
    }
  });
});
