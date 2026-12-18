/**
 * The judge refuses to boot on a route table it cannot bill or call: a reachable backend with no
 * price, or no key and channel on this install.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 * @vitest-environment node
 */
import {
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { describe, expect, it } from "vitest";

import pricingFixture from "../../__tests__/gd2-first-pricing.fixture.json" with { type: "json" };
import tableFixture from "../../__tests__/gd2-first-route-table.fixture.json" with { type: "json" };
import {
  gatedRouteTable,
  syntheticRouteTable,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { HttpInstantEvalJudgeChannels } from "../../channels/http/http.instant-eval-judge.channels.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import { MemoryInstantEvalJudgeRepositories } from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

const ALL_KEYS = {
  JEV_API_KEY: "jev-key",
  INSTANT_EVAL_DECISIONS_API_KEY: "decisions-key",
  INSTANT_EVAL_ANTHROPIC_API_KEY: "anthropic-key",
  INSTANT_EVAL_OPENAI_API_KEY: "openai-key",
};

const price = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 0 };
const FULL_PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: { "decision-a": price, "decision-b": price, "llm-a": price, "llm-b": price },
};

async function boot({
  keys = ALL_KEYS,
  pricing = FULL_PRICING,
  table = syntheticRouteTable(),
}: {
  keys?: Record<string, string>;
  /** Null leaves the price variable unset. */
  pricing?: InstantEvalJudgeRoutePricing | null;
  table?: InstantEvalJudgeRouteTable;
}) {
  const resolver = SecretsResolver.over(SecretsChain.start({ environment: keys }).withEnv());
  const config = {
    classifierBaseUrl: undefined,
    classifierModel: undefined,
    globalTokensPerSecond: 300_000,
    tenantTokensPerSecond: 150_000,
    judgeRoutes: table,
    judgeRoutePricing: pricing ?? undefined,
    openAiBaseUrl: undefined,
    gatewayBaseUrl: undefined,
    isSaas: true,
    nodeEnvironment: "production",
  };
  const secrets = resolver.scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  return InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: MemoryInstantEvalJudgeRepositories.create(),
    channels: await HttpInstantEvalJudgeChannels.create({
      config,
      secrets,
      bound: { spend: MemoryInstantEvalProviderSpendChannel.create() },
    }),
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets,
  });
}

describe("InstantEvalJudgeModule.create with a configured route table", () => {
  /** @scenario "A route table that cannot bill or call a backend refuses to boot" */
  it("boots when every reachable backend has a price and a key", async () => {
    await expect(boot({})).resolves.toBeInstanceOf(InstantEvalJudgeModule);
  });

  /** @scenario "A route table that cannot bill or call a backend refuses to boot" */
  it("refuses a table set without its prices, naming the unpriced backends", async () => {
    await expect(boot({ pricing: null })).rejects.toThrow(
      /backend decision-a: no price in the route pricing/,
    );
  });

  /** @scenario "A route table that cannot bill or call a backend refuses to boot" */
  it("refuses a backend this install holds no key for", async () => {
    const { INSTANT_EVAL_DECISIONS_API_KEY: _decisions, ...rest } = ALL_KEYS;
    await expect(boot({ keys: rest })).rejects.toThrow(
      /backend decision-a: no decisions key or channel on this install/,
    );
  });

  /** @scenario "A router key falls back to the platform's key for its provider" */
  it("boots on the platform's provider keys when the router's own are unset", async () => {
    const { JEV_API_KEY } = ALL_KEYS;
    const keys = { JEV_API_KEY, OPENAI_API_KEY: "openai-key", ANTHROPIC_API_KEY: "anthropic-key" };
    await expect(boot({ keys })).resolves.toBeInstanceOf(InstantEvalJudgeModule);
  });
});

describe("InstantEvalJudgeModule.create with a gated route table", () => {
  const GATED_PRICING: InstantEvalJudgeRoutePricing = {
    version: "test",
    backends: { "gate-a": price, "decision-a": price, "llm-b": price },
  };
  const table = gatedRouteTable();

  /** @scenario "A gate names a hosted classifier backend and an escalation, nothing else" */
  it("boots with the gate's, the primary's and the escalation's price and key", async () => {
    await expect(boot({ table, pricing: GATED_PRICING })).resolves.toBeInstanceOf(
      InstantEvalJudgeModule,
    );
  });

  /** @scenario "A route table that cannot bill or call a backend refuses to boot" */
  it("refuses a gate or an escalation with no price, naming it", async () => {
    for (const unpriced of ["gate-a", "llm-b"]) {
      const { [unpriced]: _left, ...backends } = GATED_PRICING.backends;
      await expect(boot({ table, pricing: { version: "test", backends } })).rejects.toThrow(
        new RegExp(`backend ${unpriced}: no price in the route pricing`),
      );
    }
  });

  /** @scenario "A route table that cannot bill or call a backend refuses to boot" */
  it("refuses a gate on an install with no hosted classifier key", async () => {
    const { JEV_API_KEY: _classifier, ...rest } = ALL_KEYS;
    await expect(boot({ table, pricing: GATED_PRICING, keys: rest })).rejects.toThrow(
      /backend gate-a: no jev key or channel on this install/,
    );
  });

  /** @scenario "A judged query is held at the dearest rate a route can reach" */
  it("holds a judged query at the dearest rate the gated routes reach", async () => {
    const dear = { usdPerMillionInputTokens: 7, usdPerMillionOutputTokens: 0 };
    const judge = await boot({
      table,
      pricing: { version: "test", backends: { ...GATED_PRICING.backends, "gate-a": dear } },
    });
    expect((await judge.queryHoldPricing()).usdPerMillionInputTokens).toBe(7);
  });
});

describe("InstantEvalJudgeModule.create with a Gemini decisions backend", () => {
  /** @scenario "A Gemini decisions backend without the gateway refuses boot" */
  it("refuses to boot when no gateway is configured", async () => {
    await expect(
      boot({
        table: instantEvalJudgeRouteTableSchema.parse(tableFixture),
        pricing: instantEvalJudgeRoutePricingSchema.parse(pricingFixture),
      }),
    ).rejects.toThrow(/backend gd2_scenario: a Gemini decisions model needs the gateway/);
  });
});
