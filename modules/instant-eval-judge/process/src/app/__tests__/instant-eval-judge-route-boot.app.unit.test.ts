/**
 * The judge starts on a route table it cannot fully bill or call: a reachable backend with no
 * price, or no key and channel on this install, is logged and switched off.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 * @vitest-environment node
 */
import {
  INSTANT_EVAL_PRICING,
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
} from "@langwatch/instant-eval-judge-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { describe, expect, it, vi } from "vitest";

import pricingFixture from "../../__tests__/gd2-first-pricing.fixture.json" with { type: "json" };
import tableFixture from "../../__tests__/gd2-first-route-table.fixture.json" with { type: "json" };
import {
  gatedRouteTable,
  syntheticRouteTable,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import { HttpInstantEvalJudgeChannels } from "../../channels/http/http.instant-eval-judge.channels.ts";
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
import { MemoryInstantEvalProviderSpendChannel } from "../../channels/memory/memory.instant-eval-provider-spend.channel.ts";
import { MemoryInstantEvalJudgeRepositories } from "../../repositories/memory/memory.instant-eval-judge.repositories.ts";
import { InstantEvalJudgeModule } from "../instant-eval-judge.app.ts";

/** What the last boot logged at error; the channels carry it, as a suite may swap theirs. */
let logged = { error: vi.fn() };

/** The backend was logged under its problem code and switched off, and the judge started. */
function expectSwitchedOff({
  backend,
  problem,
  words,
}: {
  backend: string;
  problem: string;
  words: string;
}): void {
  expect(logged.error).toHaveBeenCalledWith({ problem, backend }, expect.stringContaining(words));
}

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

async function boot(options: {
  keys?: Record<string, string>;
  /** Null leaves the price variable unset. */
  pricing?: InstantEvalJudgeRoutePricing | null;
  table?: InstantEvalJudgeRouteTable;
  gatewayBaseUrl?: string;
}) {
  return (await booted(options)).judge;
}

/** The judge and the channels it was built on. */
async function booted({
  keys = ALL_KEYS,
  pricing = FULL_PRICING,
  table = syntheticRouteTable(),
  gatewayBaseUrl,
}: {
  keys?: Record<string, string>;
  pricing?: InstantEvalJudgeRoutePricing | null;
  table?: InstantEvalJudgeRouteTable;
  gatewayBaseUrl?: string;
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
    gatewayBaseUrl,
    isSaas: true,
    nodeEnvironment: "production",
  };
  const secrets = resolver.scopeTo(
    "instant-eval-judge",
    Object.values(InstantEvalJudgeModule.secrets),
  );
  logged = { error: vi.fn() };
  const channels = {
    ...(await HttpInstantEvalJudgeChannels.create({
      config,
      secrets,
      bound: {
        spend: MemoryInstantEvalProviderSpendChannel.create(),
        flags: MemoryInstantEvalHostedSwitchesChannel.create(),
      },
    })),
    logger: logged,
  };
  const judge = await InstantEvalJudgeModule.create({
    dependencies: {},
    repositories: MemoryInstantEvalJudgeRepositories.create(),
    channels,
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets,
  });
  return { judge, channels };
}

describe("InstantEvalJudgeModule.create with a configured route table", () => {
  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("boots when every reachable backend has a price and a key", async () => {
    await expect(boot({})).resolves.toBeInstanceOf(InstantEvalJudgeModule);
  });

  /** @scenario "A route table takes an LLM primary with an escalation and a threshold" */
  it("starts on an LLM primary that escalates under a threshold, and refuses an LLM pair", async () => {
    const withEntry = (entry: Record<string, unknown>) => {
      const base = syntheticRouteTable();
      return {
        ...base,
        routes: { ...base.routes, search: { ...base.routes.search, short: { instant: entry } } },
      };
    };
    const entry = { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 };
    const table = instantEvalJudgeRouteTableSchema.parse(withEntry(entry));
    expect(table.routes.search.short?.instant).toMatchObject(entry);
    await expect(boot({ table })).resolves.toBeInstanceOf(InstantEvalJudgeModule);
    expect(logged.error).not.toHaveBeenCalled();
    const pair = withEntry({ primary: "decision-a", pairWith: "llm-a" });
    expect(instantEvalJudgeRouteTableSchema.validate(pair)).toBe(false);
  });

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("starts on a table set without its prices, switching the unpriced backends off", async () => {
    await expect(boot({ pricing: null })).resolves.toBeInstanceOf(InstantEvalJudgeModule);
    expectSwitchedOff({
      backend: "decision-a",
      problem: "route_backend_unpriced",
      words: "backend decision-a: no price in the route pricing",
    });
  });

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("starts with a backend this install holds no key for, switched off", async () => {
    const { INSTANT_EVAL_DECISIONS_API_KEY: _decisions, ...rest } = ALL_KEYS;
    await expect(boot({ keys: rest })).resolves.toBeInstanceOf(InstantEvalJudgeModule);
    expectSwitchedOff({
      backend: "decision-a",
      problem: "route_backend_not_held",
      words: "backend decision-a: no decisions key or channel on this install",
    });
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

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("switches off a gate or an escalation with no price, naming it", async () => {
    for (const unpriced of ["gate-a", "llm-b"]) {
      const { [unpriced]: _left, ...backends } = GATED_PRICING.backends;
      await expect(boot({ table, pricing: { version: "test", backends } })).resolves.toBeInstanceOf(
        InstantEvalJudgeModule,
      );
      expectSwitchedOff({
        backend: unpriced,
        problem: "route_backend_unpriced",
        words: `backend ${unpriced}: no price in the route pricing`,
      });
    }
  });

  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("switches off a gate on an install with no hosted classifier key", async () => {
    const { JEV_API_KEY: _classifier, ...rest } = ALL_KEYS;
    await expect(boot({ table, pricing: GATED_PRICING, keys: rest })).resolves.toBeInstanceOf(
      InstantEvalJudgeModule,
    );
    expectSwitchedOff({
      backend: "gate-a",
      problem: "route_backend_not_held",
      words: "backend gate-a: no jev key or channel on this install",
    });
  });

  /** @scenario "An unrouted judged query is held at the hosted classifier's rate where one answers it" */
  it("holds an unrouted query at the classifier's rate, however dear the routes are", async () => {
    const dear = { usdPerMillionInputTokens: 7, usdPerMillionOutputTokens: 0 };
    const judge = await boot({
      table,
      pricing: { version: "test", backends: { ...GATED_PRICING.backends, "gate-a": dear } },
    });
    expect(await judge.queryHoldPricing()).toEqual(INSTANT_EVAL_PRICING);
  });
});

describe("InstantEvalJudgeModule.create with a Gemini decisions backend", () => {
  const gd2 = {
    table: instantEvalJudgeRouteTableSchema.parse(tableFixture),
    pricing: instantEvalJudgeRoutePricingSchema.parse(pricingFixture),
  };
  const geminiDecisions = {
    text: "user: late",
    questions: [{ id: "upset", kind: "boolean", instructions: "Is the user upset?" }] as const,
    model: "gemini-decision-2",
  };

  /** @scenario "A Gemini decisions backend without the gateway starts with that leg shut" */
  it("starts when no gateway is configured, logging route_needs_gateway, and that leg skips", async () => {
    const { channels } = await booted({
      ...gd2,
      keys: { ...ALL_KEYS, INSTANT_EVAL_GEMINI_API_KEY: "gemini-key" },
    });
    expectSwitchedOff({
      backend: "gd2_scenario",
      problem: "route_needs_gateway",
      words: "a Gemini decisions model needs the gateway",
    });

    await expect(channels.hostedDecisions?.classify(geminiDecisions)).resolves.toMatchObject({
      skippedReason: "classifier_not_configured",
    });
  });

  /** @scenario "A System One backend is asked through the gateway's own route" */
  it("starts without a gateway, with a System One step switched off", async () => {
    const steps = [{ backend: "one-a", threshold: 0.3 }, { backend: "llm-a" }];
    const table = syntheticRouteTable({
      backends: { "one-a": { kind: "systemone", model: "azure/decision-model-a" } },
      search: { instant: { steps } },
    });
    const pricing = { version: "test", backends: { ...FULL_PRICING.backends, "one-a": price } };

    await expect(boot({ table, pricing })).resolves.toBeInstanceOf(InstantEvalJudgeModule);
    expectSwitchedOff({
      backend: "one-a",
      problem: "route_needs_gateway",
      words: "needs the gateway",
    });
  });

  /** @scenario "A Gemini decisions backend without the gateway starts with that leg shut" */
  it("holds a Gemini decisions backend by the gateway alone, never by a decisions key", async () => {
    const {
      INSTANT_EVAL_DECISIONS_API_KEY: _decisions,
      INSTANT_EVAL_OPENAI_API_KEY: _openAi,
      ...rest
    } = ALL_KEYS;

    await expect(
      boot({ ...gd2, keys: { ...rest, INSTANT_EVAL_GEMINI_API_KEY: "gemini-key" } }),
    ).resolves.toBeInstanceOf(InstantEvalJudgeModule);
    expectSwitchedOff({
      backend: "gd2_scenario",
      problem: "route_needs_gateway",
      words: "a Gemini decisions model needs the gateway",
    });
    expect(logged.error).not.toHaveBeenCalledWith(
      { problem: "route_backend_not_held", backend: "gd2_scenario" },
      expect.any(String),
    );
  });

  /** @scenario "A route table naming gateway backends starts on a gateway the settings cannot honour, with its gateway legs shut" */
  it.each([
    ["only the gateway key is set", undefined],
    ["the gateway origin is plaintext", "http://gateway.example.com"],
  ])("starts when %s, with no provider key, and every gateway leg skips", async (_name, origin) => {
    const { channels } = await booted({
      ...gd2,
      keys: { JEV_API_KEY: "jev-key", INSTANT_EVAL_GATEWAY_API_KEY: "vk" },
      ...(origin ? { gatewayBaseUrl: origin } : {}),
    });
    expectSwitchedOff({
      backend: "gd2_scenario",
      problem: "route_needs_gateway",
      words: "a Gemini decisions model needs the gateway",
    });

    await expect(channels.hostedDecisions?.classify(geminiDecisions)).resolves.toMatchObject({
      skippedReason: "classifier_provider_unavailable",
    });
    await expect(
      channels.llmJudge.judge({
        wire: "anthropic_messages",
        model: "claude-haiku-5-5",
        job: "search",
        question: geminiDecisions.questions[0],
        text: "user: late",
        timeoutMs: 1_000,
      }),
    ).resolves.toMatchObject({ outcome: "skipped", reason: "classifier_provider_unavailable" });
  });
});
