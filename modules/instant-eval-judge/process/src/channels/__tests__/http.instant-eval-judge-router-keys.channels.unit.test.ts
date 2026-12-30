/**
 * The router's keys on LangWatch Cloud: each one unset falls back to the platform's key for the
 * same provider, and its own name always wins when set.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 * @vitest-environment node
 */
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InstantEvalJudgeModule } from "../../app/instant-eval-judge.app.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "../http/http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalJudgeChannels } from "../http/http.instant-eval-judge.channels.ts";
import { HttpInstantEvalLlmJudgeChannel } from "../http/http.instant-eval-llm-judge.channel.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../memory/memory.instant-eval-provider-spend.channel.ts";

const PLATFORM_KEYS = {
  OPENAI_API_KEY: "platform-openai",
  ANTHROPIC_API_KEY: "platform-anthropic",
  GEMINI_API_KEY: "platform-gemini",
};

const ROUTER_KEYS = {
  INSTANT_EVAL_DECISIONS_API_KEY: "router-decisions",
  INSTANT_EVAL_OPENAI_API_KEY: "router-openai",
  INSTANT_EVAL_ANTHROPIC_API_KEY: "router-anthropic",
  INSTANT_EVAL_GEMINI_API_KEY: "router-gemini",
};

/** The keys the channels were built with: the LLM legs' per wire, and the Decisions leg's. */
async function keysBuiltFrom(
  environment: Record<string, string>,
  {
    isSaas = true,
    nodeEnvironment = "production",
  }: { isSaas?: boolean; nodeEnvironment?: string } = {},
) {
  const llmJudge = vi.spyOn(HttpInstantEvalLlmJudgeChannel, "create");
  const decisions = vi.spyOn(HttpInstantEvalHostedDecisionsChannel, "create");
  const secrets = SecretsResolver.over(SecretsChain.start({ environment }).withEnv()).scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  await HttpInstantEvalJudgeChannels.create({
    config: {
      classifierBaseUrl: undefined,
      classifierModel: undefined,
      globalTokensPerSecond: 300_000,
      tenantTokensPerSecond: 150_000,
      judgeRoutes: undefined,
      judgeRoutePricing: undefined,
      openAiBaseUrl: undefined,
      gatewayBaseUrl: undefined,
      isSaas,
      nodeEnvironment,
    },
    secrets,
    bound: {
      spend: MemoryInstantEvalProviderSpendChannel.create(),
      flags: MemoryInstantEvalHostedSwitchesChannel.create(),
    },
  });
  return {
    llm: llmJudge.mock.calls[0]?.[0].keys,
    decisions: decisions.mock.calls[0]?.[0].apiKey,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HttpInstantEvalJudgeChannels.create on LangWatch Cloud", () => {
  describe("when only the platform's provider keys are set", () => {
    /** @scenario "A router key falls back to the platform's key for its provider" */
    it("builds every router leg on the platform's key for its provider", async () => {
      const built = await keysBuiltFrom(PLATFORM_KEYS);

      expect(built.decisions).toBe("platform-openai");
      expect(built.llm).toEqual({
        anthropic_messages: "platform-anthropic",
        openai_responses: "platform-openai",
        gemini_generate_content: "platform-gemini",
      });
    });
  });

  describe("when the router's own keys are set beside the platform's", () => {
    /** @scenario "A router key falls back to the platform's key for its provider" */
    it("builds every router leg on the router's own key", async () => {
      const built = await keysBuiltFrom({ ...PLATFORM_KEYS, ...ROUTER_KEYS });

      expect(built.decisions).toBe("router-decisions");
      expect(built.llm).toEqual({
        anthropic_messages: "router-anthropic",
        openai_responses: "router-openai",
        gemini_generate_content: "router-gemini",
      });
    });
  });

  describe("when neither the router's nor the platform's keys are set", () => {
    /** @scenario "A router key falls back to the platform's key for its provider" */
    it("builds no Decisions leg and no LLM leg", async () => {
      const built = await keysBuiltFrom({});

      expect(built.decisions).toBeUndefined();
      expect(built.llm).toEqual({});
    });
  });

  describe("when the install is self-hosted and the platform's keys are set", () => {
    /** @scenario "A router key falls back to the platform's key for its provider" */
    it("builds no Decisions leg and no LLM leg", async () => {
      const built = await keysBuiltFrom(PLATFORM_KEYS, {
        isSaas: false,
        nodeEnvironment: "production",
      });

      expect(built.decisions).toBeUndefined();
      expect(built.llm).toEqual({});
    });
  });
});
