/**
 * Whether a call of yes or no questions routes with the search route, and its cost ceiling.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING,
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
  InstantEvalClassifierUnavailableError,
  InstantEvalJudgeStoppedError,
  type InstantEvalJudgement,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { MemoryInstantEvalClassifierChannel } from "../../__tests__/support/instant-eval-classifier.test-fakes.ts";
import {
  choiceOf,
  gatedRouteTable,
  rating,
  SYNTHETIC_KINDS,
  syntheticRouteTable,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  ScriptedInstantEvalHostedDecisionsChannel,
  ScriptedInstantEvalLlmJudgeChannel,
} from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import { InstantEvalJudgeRouterService } from "../../services/instant-eval-judge-router.service.ts";
import { instantEvalJudgeSendWorstCaseNanoUsd } from "../instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalJudgeSearchCallOf,
  isSearchReachingAnLlm,
} from "../instant-eval-judge-search-call.rules.ts";

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "gate-a": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 },
    "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "llm-a": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
    "llm-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
  },
};
const Q = yesNo("q", "is the user upset");
const TEXT = "user: late again";

function callOf({
  table = syntheticRouteTable(),
  pricing = PRICING,
  isCloud = true,
  text = TEXT,
  questions = [Q],
  ...rest
}: {
  table?: Parameters<typeof instantEvalJudgeSearchCallOf>[0]["table"];
  pricing?: InstantEvalJudgeRoutePricing;
  isCloud?: boolean;
  text?: string;
  questions?: readonly InstantEvalQuestion[];
  coverage?: "yes_no" | "every_call";
  hasHostedClassifier?: boolean;
  route?: InstantEvalJudgeRouteRequest;
} = {}) {
  return instantEvalJudgeSearchCallOf({ table, pricing, isCloud, text, questions, ...rest });
}

describe("the routed search call", () => {
  /** @scenario "A yes or no call routes with the search route when the table reaches an LLM" */
  it("routes yes or no questions on a table whose search slots reach an LLM", () => {
    const call = callOf();
    expect(call.outcome).toBe("routed");
    expect(call.outcome === "routed" && call.ceilingNanoUsd).toBeGreaterThan(0);
  });

  /** @scenario "A call with no search table sends no route" */
  it("is unrouted on the public table, where every slot is the hosted classifier", () => {
    const call = callOf({
      table: INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
      pricing: INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_PRICING,
    });
    expect(call).toEqual({ outcome: "unrouted" });
  });

  /** @scenario "Score, category and mixed calls send no route" */
  it.each([
    ["a score question", [rating("s", "how polite")]],
    ["a category question", [choiceOf("c", "which topic", ["a", "b"])]],
    ["a mix of kinds", [Q, rating("s", "how polite")]],
    ["no question", []],
    ["21 questions", Array.from({ length: 21 }, (_, at) => yesNo(`q${at}`, "is the user upset"))],
  ])("is unrouted for %s", (_, questions) => {
    expect(callOf({ questions })).toEqual({ outcome: "unrouted" });
  });

  describe("when the caller asks for every call", () => {
    const table = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
    const ceilingOf = (questions: readonly InstantEvalQuestion[]) => {
      const call = callOf({ table, questions, coverage: "every_call" });
      if (call.outcome !== "routed") throw new Error("expected the call to route");
      return call.ceilingNanoUsd;
    };
    const SCORE = rating("s", "how polite");
    const TOPIC = choiceOf("c", "which topic", ["a", "b"]);

    /** @scenario "Every kind of call routes when the caller asks for every call" */
    it("routes each kind, a mix at the sum of its kinds, and more than 20 questions", () => {
      expect(ceilingOf([SCORE])).toBeGreaterThan(0);
      expect(ceilingOf([TOPIC])).toBeGreaterThan(0);
      expect(ceilingOf([Q, SCORE, TOPIC])).toBeCloseTo(
        ceilingOf([Q]) + ceilingOf([SCORE]) + ceilingOf([TOPIC]),
        0,
      );
      expect(
        ceilingOf(Array.from({ length: 21 }, (_, at) => yesNo(`q${at}`, "is the user upset"))),
      ).toBeGreaterThan(ceilingOf([Q]));
    });

    /** @scenario "Every kind of call routes when the caller asks for every call" */
    it("is unrouted for no question, or a kind the table has no slot for", () => {
      expect(callOf({ table, questions: [], coverage: "every_call" })).toEqual({
        outcome: "unrouted",
      });
      expect(callOf({ questions: [SCORE], coverage: "every_call" })).toEqual({
        outcome: "unrouted",
      });
    });

    /** @scenario "Every call routes where no hosted classifier can answer" */
    it("routes whatever the caller asked for where there is no hosted classifier", () => {
      expect(callOf({ table, questions: [SCORE], hasHostedClassifier: false })).toMatchObject({
        outcome: "routed",
        isOnlyAnswer: true,
      });
      expect(callOf({ table, questions: [SCORE], coverage: "every_call" })).not.toHaveProperty(
        "isOnlyAnswer",
      );
    });
  });

  describe("when an LLM is asked first", () => {
    const table = syntheticRouteTable({
      search: {
        instant: { primary: "decision-a", escalateTo: "llm-b", threshold: 0.6 },
      },
      kinds: { category: { sureness: "margin", default: { instant: { primary: "llm-b" } } } },
    });
    const TOPIC = choiceOf("c", "which topic", ["a", "b"]);
    /** 200 KB of dense message JSON, about 74,000 tokens. */
    const LONG = '{"role":"user","content":"late"},'.repeat(6_250);
    const judgedTokensOf = (text: string, questions: readonly InstantEvalQuestion[]) => {
      const call = callOf({ table, text, questions, coverage: "every_call" });
      return call.outcome === "routed" ? call.judgedTokens : undefined;
    };

    /** @scenario "A routed call says how much of a long text its first models read" */
    it("counts a long text as the LLM keeps it, once per question", () => {
      const one = judgedTokensOf(LONG, [TOPIC]) ?? 0;

      expect(one).toBeGreaterThan(estimateJudgedTextTokens({ text: LONG }));
      expect(one).toBeGreaterThan(
        2 * estimateInstantEvalRequestTokens({ text: LONG, questions: [TOPIC] }),
      );
      expect(judgedTokensOf(LONG, [TOPIC, { ...TOPIC, id: "d" }])).toBeCloseTo(2 * one, -2);
      // Past the LLM's own cut nothing more is read.
      expect(judgedTokensOf(LONG.repeat(5), [TOPIC])).toBe(judgedTokensOf(LONG.repeat(3), [TOPIC]));
    });

    /** @scenario "A routed call says how much of a long text its first models read" */
    it("counts the classifier's cut for a question a decision model answers first", () => {
      const cut = estimateInstantEvalRequestTokens({ text: LONG, questions: [Q] });

      expect(callOf({ table, text: LONG })).toMatchObject({ outcome: "routed" });
      expect(judgedTokensOf(LONG, [Q])).toBeUndefined();
      expect(judgedTokensOf(LONG, [Q, TOPIC])).toBe((judgedTokensOf(LONG, [TOPIC]) ?? 0) + cut);
    });

    /** @scenario "A routed call says how much of a long text its first models read" */
    it("counts what stands in for a first model that is switched off", () => {
      const off: InstantEvalJudgeRouteTable = {
        ...table,
        backends: {
          ...table.backends,
          "decision-a": { ...table.backends["decision-a"]!, enabled: false, fallbacks: ["llm-a"] },
        },
      };
      const call = callOf({ table: off, text: LONG });

      expect(call).toMatchObject({ judgedTokens: expect.any(Number) });
    });

    /** @scenario "A routed call says how much of a long text its first models read" */
    it("counts the next step where nothing stands in for the first", () => {
      const off: InstantEvalJudgeRouteTable = {
        ...table,
        backends: {
          ...table.backends,
          "decision-a": { ...table.backends["decision-a"]!, enabled: false, fallbacks: [] },
        },
      };

      const call = callOf({ table: off, text: LONG });

      expect(call).toMatchObject({ judgedTokens: expect.any(Number) });
    });
  });

  describe("when only some of a call's kinds, or none, reach an LLM", () => {
    /** Yes or no asks the classifier alone; a score escalates to an LLM. */
    const base = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
    const classifierOnly = { instant: { primary: "decision-b" } };
    const table = {
      ...base,
      routes: {
        ...base.routes,
        search: {
          short: classifierOnly,
          medium: classifierOnly,
          long: classifierOnly,
          arithmetic: classifierOnly,
        },
      },
    } as typeof base;

    /** @scenario "Every kind of call routes when the caller asks for every call" */
    it("routes a mixed call when one of its kinds does", () => {
      const every = { table, coverage: "every_call" } as const;
      expect(callOf({ ...every, questions: [Q, rating("s", "how polite")] }).outcome).toBe(
        "routed",
      );
      expect(callOf({ ...every, questions: [Q] })).toEqual({ outcome: "unrouted" });
    });
  });

  /** @scenario "A routed single call's hold is never below its charge" */
  it("holds the backends of the mode the call names, not the default mode's", () => {
    const base = syntheticRouteTable();
    const table = { ...base, defaultMode: { ...base.defaultMode, search: "instant" as const } };
    const ceilingOf = (route?: InstantEvalJudgeRouteRequest) => {
      const call = callOf({ table, coverage: "every_call", ...(route ? { route } : {}) });
      if (call.outcome !== "routed") throw new Error("expected the call to route");
      return call.ceilingNanoUsd;
    };
    expect(ceilingOf({ job: "search", mode: "accurate" })).toBeGreaterThan(ceilingOf());
  });

  /** @scenario "A routed call's worst case counts every step of its route" */
  it("holds the sum of every step's worst case", () => {
    const ceilingOf = (entry: Record<string, unknown>) => {
      const call = callOf({
        table: syntheticRouteTable({
          backends: { "decision-a": { kind: "decisions", model: "decision-model-a" } },
          search: { instant: entry },
        }),
      });
      if (call.outcome !== "routed") throw new Error("expected the call to route");
      return call.ceilingNanoUsd;
    };
    const first = { backend: "decision-a", threshold: 0.3 };
    const two = ceilingOf({ steps: [first, { backend: "llm-a" }] });
    const three = ceilingOf({
      steps: [
        first,
        { backend: "llm-b", threshold: 0.6, expectedShare: 0.1 },
        { backend: "llm-a" },
      ],
    });

    expect(two).toBe(ceilingOf({ primary: "decision-a", escalateTo: "llm-a", threshold: 0.3 }));
    expect(three - two).toBeGreaterThanOrEqual(ceilingOf({ primary: "llm-b" }));
  });

  /** @scenario "The deployed prices may set the rates of a routed run's maximum" */
  it("carries the prices' own run ceiling, and none when they name none", () => {
    const searchCeiling = { usdPerMillionTokens: 0.2, usdPerMillionQuestions: 130 };
    expect(callOf({ pricing: { ...PRICING, searchCeiling } })).toMatchObject({
      runCeiling: searchCeiling,
    });
    expect(callOf()).not.toHaveProperty("runCeiling");
  });

  /** @scenario "A call with no search table sends no route" */
  it("is unrouted off LangWatch Cloud, and when a backend has no price", () => {
    expect(callOf({ isCloud: false })).toEqual({ outcome: "unrouted" });
    const { "llm-b": _, ...unpriced } = PRICING.backends;
    expect(callOf({ pricing: { version: "x", backends: unpriced } })).toEqual({
      outcome: "unrouted",
    });
  });

  /** @scenario "A call with no search table sends no route" */
  it("is unrouted when an LLM sits only in a mode above the search default", () => {
    const base = syntheticRouteTable();
    const classifierOnly = { instant: { primary: "decision-b" } };
    const table = {
      ...base,
      defaultMode: { ...base.defaultMode, search: "instant" as const },
      routes: {
        ...base.routes,
        search: {
          short: { ...classifierOnly, balanced: { primary: "llm-b" } },
          medium: classifierOnly,
          long: classifierOnly,
          arithmetic: classifierOnly,
        },
      },
    } as typeof base;
    expect(callOf({ table })).toEqual({ outcome: "unrouted" });
  });

  /** @scenario "A call routes only where an enabled LLM can be reached" */
  it.each([
    ["is unrouted when the only LLM its search slots name is disabled", "disabled", "unrouted"],
    [
      "routes when an LLM is reached only as the hosted classifier's fallback",
      "fallback",
      "routed",
    ],
    ["is unrouted when that fallback LLM is disabled", "disabled fallback", "unrouted"],
  ])("%s", (_, how, outcome) => {
    const base = syntheticRouteTable();
    const isEnabled = how === "fallback";
    const backends = {
      ...base.backends,
      "llm-a": { ...base.backends["llm-a"]!, enabled: isEnabled },
      "llm-b": { ...base.backends["llm-b"]!, enabled: isEnabled },
      ...(how === "disabled"
        ? {}
        : { "decision-b": { ...base.backends["decision-b"]!, fallbacks: ["llm-b"] } }),
    };
    const classifierFirst = { instant: { primary: "decision-b" } };
    const search =
      how === "disabled" ? { ...classifierFirst, balanced: { primary: "llm-b" } } : classifierFirst;
    const slots = { short: search, medium: search, long: search, arithmetic: search };
    const table = { ...base, backends, routes: { ...base.routes, search: slots } } as typeof base;

    expect(callOf({ table }).outcome).toBe(outcome);
  });

  /** @scenario "A call routes only where an enabled LLM can be reached" */
  it("is unrouted when its own bucket's entry is switched off, though another bucket routes", () => {
    const base = syntheticRouteTable();
    const backends = {
      ...base.backends,
      "decision-b": { ...base.backends["decision-b"]!, enabled: false },
    };
    const llmFirst = { instant: { primary: "llm-a" } };
    const offFirst = { instant: { primary: "decision-b" } };
    const search = { short: offFirst, medium: llmFirst, long: llmFirst, arithmetic: llmFirst };
    const table = { ...base, backends, routes: { ...base.routes, search } } as typeof base;

    expect(callOf({ table }).outcome).toBe("unrouted");
    expect(callOf({ table, text: "word ".repeat(2_000) }).outcome).toBe("routed");
    expect(callOf({ table, hasHostedClassifier: false })).toMatchObject({
      outcome: "routed",
      isOnlyAnswer: true,
    });
  });

  /** @scenario "A call routes only where an enabled LLM can be reached" */
  it.each([
    ["its fallback", { instant: { primary: "decision-b" } }, ["llm-b"]],
    [
      "its escalation",
      { instant: { primary: "decision-b", escalateTo: "llm-b", threshold: 0.6 } },
      [],
    ],
  ])("routes past a switched-off, unpriced primary to %s", (_, entry, fallbacks) => {
    const base = syntheticRouteTable();
    const backends = {
      ...base.backends,
      "decision-b": { ...base.backends["decision-b"]!, enabled: false, fallbacks },
    };
    const search = { short: entry, medium: entry, long: entry, arithmetic: entry };
    const table = { ...base, backends, routes: { ...base.routes, search } } as typeof base;
    const { "decision-b": _off, ...priced } = PRICING.backends;

    expect(callOf({ table, pricing: { version: "x", backends: priced } }).outcome).toBe("routed");
    expect(isSearchReachingAnLlm({ table })).toBe(true);
  });

  /** @scenario "A routed call is held at its worst case" */
  it("counts every send of a gated plan, so it ceilings above an ungated one", () => {
    const gated = callOf({ table: gatedRouteTable() });
    const plain = callOf();
    if (gated.outcome !== "routed" || plain.outcome !== "routed") {
      throw new Error("both tables are expected to route");
    }
    expect(gated.ceilingNanoUsd).toBeGreaterThan(plain.ceilingNanoUsd);
  });
});

function judgedOf({
  probability,
  text,
  questions,
}: {
  probability: number;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): InstantEvalJudgement {
  return {
    verdicts: questions.map((question) => ({ questionId: question.id, probability })),
    inputTokens: text.length + 200,
    isTextTruncated: false,
  };
}

type LegPattern = { decisionFails: boolean; llmFails: boolean; probability: number };

function routerOf({
  table,
  text,
  questions,
  pattern,
}: {
  table: ReturnType<typeof syntheticRouteTable>;
  text: string;
  questions: readonly InstantEvalQuestion[];
  pattern: LegPattern;
}) {
  const { decisionFails, llmFails, probability } = pattern;
  const decisionAnswer = () => {
    if (decisionFails) throw new InstantEvalClassifierUnavailableError();
    return judgedOf({ probability, text, questions });
  };
  return InstantEvalJudgeRouterService.create({
    table,
    pricing: PRICING,
    classifier: MemoryInstantEvalClassifierChannel.create({ answer: async () => decisionAnswer() }),
    hostedDecisions: ScriptedInstantEvalHostedDecisionsChannel.create({ answer: decisionAnswer }),
    llmJudge: ScriptedInstantEvalLlmJudgeChannel.create({
      answer: () =>
        llmFails
          ? {
              outcome: "skipped",
              reason: "classifier_failed",
              inputTokens: 5_000,
              outputTokens: 1_000,
            }
          : {
              outcome: "answered",
              verdict: true,
              inputTokens: text.length + 300,
              outputTokens: 100,
            },
    }),
    limiter: MemoryInstantEvalRateLimiter.create(),
    logger: { error: () => undefined, warn: () => undefined },
  });
}

const LEG_PATTERNS: LegPattern[] = [false, true].flatMap((decisionFails) =>
  [false, true].flatMap((llmFails) =>
    [0.5, 0.02].map((probability) => ({ decisionFails, llmFails, probability })),
  ),
);

/** What the call cost: its answer, or the legs a stop paid for; a stop with none cost nothing. */
async function spentOn({
  router,
  text,
  questions,
}: {
  router: InstantEvalJudgeRouterService;
  text: string;
  questions: readonly InstantEvalQuestion[];
}): Promise<number> {
  try {
    const judged = await router.classify({ projectId: "p", text, questions, route: SEARCH_ROUTE });
    return judged.costNanoUsd ?? 0;
  } catch (error) {
    if (error instanceof InstantEvalJudgeStoppedError) return error.costNanoUsd;
    if (error instanceof InstantEvalClassifierUnavailableError) return 0;
    throw error;
  }
}

describe("a routed search call's ceiling", () => {
  /** @scenario "Only an LLM answer the router compares is asked how sure it is" */
  it("adds up an LLM primary's longer prompt and the escalation's plain one", () => {
    const base = syntheticRouteTable();
    const entry = { primary: "llm-a", escalateTo: "llm-b", threshold: 0.6 };
    const table = instantEvalJudgeRouteTableSchema.parse({
      ...base,
      routes: {
        ...base.routes,
        search: { ...base.routes.search, short: { instant: entry, balanced: entry } },
      },
    });
    const worstCaseOf = (backend: string, comparedIds?: ReadonlySet<string>) =>
      instantEvalJudgeSendWorstCaseNanoUsd({
        backend,
        table,
        pricing: PRICING,
        job: "search",
        text: TEXT,
        questions: [Q],
        comparedIds,
      });
    const compared = worstCaseOf("llm-a", new Set([Q.id]));

    const call = callOf({ table });

    expect(compared).toBeGreaterThan(worstCaseOf("llm-a"));
    expect(call).toMatchObject({
      outcome: "routed",
      ceilingNanoUsd: compared + worstCaseOf("llm-b"),
    });
  });

  /** @scenario "A routed call is held at its worst case" */
  it.each(
    [1, 2, 3].flatMap((count) => [
      ["synthetic", count, syntheticRouteTable] as const,
      ["gated", count, gatedRouteTable] as const,
    ]),
  )(
    "is never passed by the summed cost of any pattern of failing and answering legs, %s with %i questions",
    async (_, count, makeTable) => {
      const table = makeTable();
      const questions = [Q, yesNo("q2", "is the user polite"), yesNo("q3", "is it urgent")].slice(
        0,
        count,
      );
      for (const text of [TEXT, "x ".repeat(4_000), "word ".repeat(20_000)]) {
        const call = callOf({ table, text, questions });
        if (call.outcome !== "routed") continue;
        for (const pattern of LEG_PATTERNS) {
          const cost = await spentOn({
            router: routerOf({ table, text, questions, pattern }),
            text,
            questions,
          });
          expect(cost).toBeLessThanOrEqual(call.ceilingNanoUsd);
        }
      }
    },
  );
});
