/**
 * A route table or price list that cannot be read never stops the app starting: the judge logs it
 * once under its problem code and runs unrouted, as if neither routing variable were set.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 * @vitest-environment node
 */
import {
  instantEvalJudgeConfig,
  type InstantEvalJudgeRoutePricing,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { describe, expect, it, vi } from "vitest";

import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { HttpInstantEvalJudgeChannels } from "../../channels/http/http.instant-eval-judge.channels.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import { MemoryInstantEvalJudgeRepositories } from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const KEYS = {
  JEV_API_KEY: "jev-key",
  INSTANT_EVAL_DECISIONS_API_KEY: "decisions-key",
  INSTANT_EVAL_ANTHROPIC_API_KEY: "anthropic-key",
  INSTANT_EVAL_OPENAI_API_KEY: "openai-key",
};

const price = { usdPerMillionInputTokens: 9, usdPerMillionOutputTokens: 0 };
const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: { "decision-a": price, "decision-b": price, "llm-a": price, "llm-b": price },
};
const TABLE_JSON = JSON.stringify(syntheticRouteTable());
const PRICING_JSON = JSON.stringify(PRICING);

/** A value no log line may carry back, as a secret pasted into the wrong variable would be. */
const PASTED = "sk-pasted-into-the-wrong-variable-0001";

const SEARCH = {
  text: "the answer the judge reads",
  questions: [{ id: "q1", kind: "boolean", instructions: "Is it polite?" }] as const,
};

/** Starts the judge on the routing variables as a deployment sets them, read the real way. */
async function start(routing: {
  INSTANT_EVAL_JUDGE_ROUTES?: string;
  INSTANT_EVAL_JUDGE_PRICING?: string;
}) {
  // Each variable through its own leaf's schema: the parse the process runs at start.
  const { judgeRoutes, judgeRoutePricing } = instantEvalJudgeConfig;
  const config = {
    classifierBaseUrl: undefined,
    classifierModel: undefined,
    gatewayBaseUrl: undefined,
    openAiBaseUrl: undefined,
    globalTokensPerSecond: 300_000,
    tenantTokensPerSecond: 150_000,
    judgeRoutes: judgeRoutes.schema.parse(routing.INSTANT_EVAL_JUDGE_ROUTES),
    judgeRoutePricing: judgeRoutePricing.schema.parse(routing.INSTANT_EVAL_JUDGE_PRICING),
    isSaas: true,
    nodeEnvironment: "production",
  };
  const resolver = SecretsResolver.over(SecretsChain.start({ environment: KEYS }).withEnv());
  const secrets = resolver.scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  const logger = { error: vi.fn() };
  const judge = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: MemoryInstantEvalJudgeRepositories.create(),
    channels: {
      ...(await HttpInstantEvalJudgeChannels.create({
        config,
        secrets,
        bound: { spend: MemoryInstantEvalProviderSpendChannel.create() },
      })),
      logger,
    },
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets,
  });
  return { judge, logger };
}

/** The judge started as it does with neither variable set: unrouted, at the unrouted hold. */
async function expectUnrouted(judge: InstantEvalJudgeModule): Promise<void> {
  const { judge: unset } = await start({});
  expect(await judge.routedSearchCall(SEARCH)).toEqual({ outcome: "unrouted" });
  expect(await judge.queryHoldPricing()).toEqual(await unset.queryHoldPricing());
}

describe("InstantEvalJudgeModule.create with routing read in full", () => {
  it("routes, so the cases below can tell routed from unrouted", async () => {
    const { judge, logger } = await start({
      INSTANT_EVAL_JUDGE_ROUTES: TABLE_JSON,
      INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON,
    });
    expect((await judge.routedSearchCall(SEARCH)).outcome).toBe("routed");
    expect((await judge.queryHoldPricing()).usdPerMillionInputTokens).toBe(9);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("InstantEvalJudgeModule.create with a malformed route table", () => {
  /** @scenario "The app starts with a malformed route table and the judge runs unrouted" */
  it.each([
    [
      "not JSON, beside valid prices",
      { INSTANT_EVAL_JUDGE_ROUTES: `{${PASTED}`, INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON },
      "is not valid JSON",
    ],
    [
      "out-of-order buckets, with no prices",
      {
        INSTANT_EVAL_JUDGE_ROUTES: JSON.stringify({
          ...syntheticRouteTable(),
          buckets: [
            { name: "long", maxTokens: null },
            { name: "short", maxTokens: 1500 },
          ],
        }),
      },
      "is not a valid route table",
    ],
    [
      "a slot with no instant entry, beside valid prices",
      {
        INSTANT_EVAL_JUDGE_ROUTES: JSON.stringify({
          ...syntheticRouteTable(),
          routes: { search: { short: {}, medium: {}, long: {} } },
        }),
        INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON,
      },
      "is not a valid route table",
    ],
    [
      "a decisions backend with a path for a model",
      {
        INSTANT_EVAL_JUDGE_ROUTES: JSON.stringify({
          ...syntheticRouteTable(),
          backends: {
            ...syntheticRouteTable().backends,
            "decision-a": {
              kind: "decisions",
              model: "gemini-x/../../v1",
              fallbacks: ["decision-b"],
            },
          },
        }),
        INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON,
      },
      "is not a valid route table",
    ],
  ])(
    "starts on a table that is %s, logs routes_malformed once and runs unrouted",
    async (_name, routing, words) => {
      const { judge, logger } = await start(routing);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        { problem: "routes_malformed", variable: "INSTANT_EVAL_JUDGE_ROUTES" },
        expect.stringContaining(`INSTANT_EVAL_JUDGE_ROUTES ${words}`),
      );
      await expectUnrouted(judge);
    },
  );
});

describe("InstantEvalJudgeModule.create with malformed route prices", () => {
  /** @scenario "The app starts with malformed route prices and the judge runs unrouted" */
  it.each([
    [
      "not JSON, beside a valid table",
      { INSTANT_EVAL_JUDGE_ROUTES: TABLE_JSON, INSTANT_EVAL_JUDGE_PRICING: PASTED },
      "is not valid JSON",
    ],
    [
      "a negative price, beside a valid table",
      {
        INSTANT_EVAL_JUDGE_ROUTES: TABLE_JSON,
        INSTANT_EVAL_JUDGE_PRICING: JSON.stringify({
          version: "test",
          backends: { "decision-a": { usdPerMillionInputTokens: -1 } },
        }),
      },
      "is not a valid price list",
    ],
    [
      "set with no table",
      { INSTANT_EVAL_JUDGE_PRICING: JSON.stringify({ backends: {} }) },
      "is not a valid price list",
    ],
  ])(
    "starts on prices that are %s, logs pricing_malformed once and runs unrouted",
    async (_name, routing, words) => {
      const { judge, logger } = await start(routing);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        { problem: "pricing_malformed", variable: "INSTANT_EVAL_JUDGE_PRICING" },
        expect.stringContaining(`INSTANT_EVAL_JUDGE_PRICING ${words}`),
      );
      await expectUnrouted(judge);
    },
  );
});

describe("InstantEvalJudgeModule.create with both routing variables malformed", () => {
  /** @scenario "The app starts with a malformed route table and the judge runs unrouted" */
  it("logs each under its own code and runs unrouted", async () => {
    const { judge, logger } = await start({
      INSTANT_EVAL_JUDGE_ROUTES: "{",
      INSTANT_EVAL_JUDGE_PRICING: "{",
    });
    expect(logger.error.mock.calls.map(([fields]) => fields)).toEqual([
      { problem: "routes_malformed", variable: "INSTANT_EVAL_JUDGE_ROUTES" },
      { problem: "pricing_malformed", variable: "INSTANT_EVAL_JUDGE_PRICING" },
    ]);
    await expectUnrouted(judge);
  });

  /** @scenario "The app starts with a malformed route table and the judge runs unrouted" */
  it("never logs the value it could not read", async () => {
    const { logger } = await start({
      INSTANT_EVAL_JUDGE_ROUTES: `{"version": "${PASTED}"}`,
      INSTANT_EVAL_JUDGE_PRICING: `[${PASTED}`,
    });
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PASTED);
  });
});
