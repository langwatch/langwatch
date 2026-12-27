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
import { MemoryInstantEvalHostedSwitchesChannel } from "../../channels/memory/memory.instant-eval-hosted-switches.channel.ts";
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
        bound: {
          spend: MemoryInstantEvalProviderSpendChannel.create(),
          flags: MemoryInstantEvalHostedSwitchesChannel.create(),
        },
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
  /**
   * @scenario "The app starts with a malformed route table and the judge runs unrouted"
   * @scenario "The app starts with malformed route prices and the judge runs unrouted"
   */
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

/** A route table edited through its parsed shape, as an operator's hand edit would be. */
function tableJson(edit: (table: Record<string, any>) => void): string {
  const table = JSON.parse(TABLE_JSON) as Record<string, any>;
  edit(table);
  return JSON.stringify(table);
}

describe("InstantEvalJudgeModule.create on tables the route scenarios refuse", () => {
  const startsUnrouted = async (routes: string) => {
    const { judge, logger } = await start({
      INSTANT_EVAL_JUDGE_ROUTES: routes,
      INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON,
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      { problem: "routes_malformed", variable: "INSTANT_EVAL_JUDGE_ROUTES" },
      expect.stringContaining("INSTANT_EVAL_JUDGE_ROUTES is not a valid route table"),
    );
    await expectUnrouted(judge);
    return "routes_malformed";
  };

  /** @scenario "The route table refuses a slot without an instant entry" */
  it.each([
    [
      "a slot with no instant entry",
      (t: Record<string, any>) => (t.routes.search.short = { balanced: { primary: "decision-a" } }),
    ],
    [
      "an escalation with neither a threshold nor a gate",
      (t: Record<string, any>) =>
        (t.routes.search.short = { instant: { primary: "decision-a", escalateTo: "llm-a" } }),
    ],
  ])("starts unrouted on %s", async (_name, edit) => {
    expect(await startsUnrouted(tableJson(edit))).toBe("routes_malformed");
  });

  /** @scenario "The route table refuses an entry that can never answer as written" */
  it.each([
    [
      "an escalation to its own primary",
      (t: Record<string, any>) =>
        (t.routes.search.short = {
          instant: { primary: "decision-a", escalateTo: "decision-a", threshold: 0.5 },
        }),
    ],
    [
      "a pair whose second backend is its primary",
      (t: Record<string, any>) =>
        (t.routes.search.short = { instant: { primary: "decision-a", pairWith: "decision-a" } }),
    ],
    [
      "a threshold with nothing to escalate to",
      (t: Record<string, any>) =>
        (t.routes.search.short = { instant: { primary: "decision-a", threshold: 0.9 } }),
    ],
    [
      "a slot key that is not a bucket",
      (t: Record<string, any>) => (t.routes.search.stray = { instant: { primary: "decision-a" } }),
    ],
  ])("starts unrouted on %s", async (_name, edit) => {
    expect(await startsUnrouted(tableJson(edit))).toBe("routes_malformed");
  });

  /** @scenario "A decision-model backend names its model in the table" */
  it("starts unrouted on a Decisions backend that names no model", async () => {
    const routes = tableJson((t) => {
      t.backends["decision-a"] = { kind: "decisions", fallbacks: ["decision-b"] };
    });
    expect(await startsUnrouted(routes)).toBe("routes_malformed");
  });

  /** @scenario "A pair names decision models only" */
  it.each([
    [
      "an LLM pair member",
      (t: Record<string, any>) =>
        (t.routes.search.short = { instant: { primary: "decision-a", pairWith: "llm-a" } }),
    ],
    [
      "a pair member whose fallback is an LLM",
      (t: Record<string, any>) => {
        t.backends["decision-b"] = { kind: "jev", fallbacks: ["llm-a"] };
        t.routes.search.short = { instant: { primary: "decision-a", pairWith: "decision-b" } };
      },
    ],
  ])("starts unrouted on %s", async (_name, edit) => {
    expect(await startsUnrouted(tableJson(edit))).toBe("routes_malformed");
  });
});

describe("InstantEvalJudgeModule.create never logs a name an operator typed", () => {
  /** @scenario "The app starts with a malformed route table and the judge runs unrouted" */
  it("keeps a secret pasted as a fallback, a stray key or a slot out of the route log", async () => {
    for (const edit of [
      (t: Record<string, any>) => (t.backends["decision-a"].fallbacks = [PASTED]),
      (t: Record<string, any>) => (t.routes.search.short = { [PASTED]: {} }),
      (t: Record<string, any>) =>
        (t.routes.search[PASTED] = { instant: { primary: "decision-a" } }),
      (t: Record<string, any>) => (t.kinds = { [PASTED]: {} }),
    ]) {
      const { logger } = await start({
        INSTANT_EVAL_JUDGE_ROUTES: tableJson(edit),
        INSTANT_EVAL_JUDGE_PRICING: PRICING_JSON,
      });
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PASTED);
    }
  });

  /** @scenario "The app starts with malformed route prices and the judge runs unrouted" */
  it("keeps a secret pasted as a backend name, a price key or a version out of the price log", async () => {
    for (const pricing of [
      { version: "test", backends: { [PASTED]: { usdPerMillionInputTokens: -1 } } },
      { version: "test", backends: { "decision-a": { [PASTED]: 1 } } },
      { version: [PASTED], backends: {} },
    ]) {
      const { logger } = await start({
        INSTANT_EVAL_JUDGE_ROUTES: TABLE_JSON,
        INSTANT_EVAL_JUDGE_PRICING: JSON.stringify(pricing),
      });
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain(PASTED);
    }
  });
});
