/**
 * What a routed judge call is expected to be charged before it runs: the planned legs at the
 * route table's prices, priced by the charge's own rules.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  gatedRouteTable,
  rating,
  syntheticRouteTable,
  SYNTHETIC_KINDS,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  instantEvalJudgeGateInputOf,
  instantEvalJudgeGateQuestionOf,
} from "../instant-eval-judge-gate.rules.ts";
import {
  instantEvalJudgeCallCostOf,
  instantEvalJudgeSendWorstCaseNanoUsd,
} from "../instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeRoutedEstimateOf } from "../instant-eval-judge-routed-estimate.rules.ts";
import { instantEvalLlmJudgePromptOf } from "../instant-eval-llm-judge-wire.rules.ts";

const PRICING: InstantEvalJudgeRoutePricing = {
  version: "test",
  backends: {
    "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 0 },
    "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
    "llm-a": { usdPerMillionInputTokens: 2, usdPerMillionOutputTokens: 8 },
    "llm-b": { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 },
  },
};
const Q = yesNo("q", "is the user upset");
const TEXT = "user: late again";
const MARKUP = 1.3;

function estimateOf({
  mode,
  route = { job: "llm_judge", ...(mode ? { mode } : {}) },
  questions = [Q],
  isCloud = true,
  pricing = PRICING,
  table = syntheticRouteTable(),
}: {
  mode?: "instant" | "balanced" | "accurate";
  route?: InstantEvalJudgeRouteRequest;
  questions?: readonly InstantEvalQuestion[];
  isCloud?: boolean;
  pricing?: InstantEvalJudgeRoutePricing;
  table?: ReturnType<typeof syntheticRouteTable>;
} = {}) {
  return instantEvalJudgeRoutedEstimateOf({
    route,
    table,
    pricing,
    isCloud,
    text: TEXT,
    questions,
  });
}

function priceOf(estimate: ReturnType<typeof estimateOf>): number {
  return estimate.outcome === "estimated" ? estimate.priceUsd : Number.NaN;
}

describe("the routed judge call's expected price", () => {
  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("prices a decision leg at its input rate, at the markup, in nano-USD", () => {
    const tokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: [Q] });
    const costNanoUsd = Math.round(tokens * 0.1 * 1_000);

    const estimate = estimateOf();

    expect(estimate).toMatchObject({ outcome: "estimated", judgedTokens: tokens });
    expect(priceOf(estimate)).toBeCloseTo((costNanoUsd * MARKUP) / 1e9, 12);
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("prices an LLM leg per question over its prompt and an output allowance", () => {
    const { system, user, tool } = instantEvalLlmJudgePromptOf({
      job: "llm_judge",
      question: Q,
      text: TEXT,
    });
    const inputTokens = estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) });
    const costNanoUsd = Math.round((inputTokens * 1 + 256 * 5) * 1_000);

    const estimate = estimateOf({ mode: "accurate", questions: [Q, { ...Q, id: "q2" }] });

    expect(estimate).toMatchObject({ outcome: "estimated", judgedTokens: 2 * inputTokens });
    expect(priceOf(estimate)).toBeCloseTo((2 * costNanoUsd * MARKUP) / 1e9, 12);
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("is unrouted off LangWatch Cloud", () => {
    expect(estimateOf({ isCloud: false })).toEqual({ outcome: "unrouted" });
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("is unrouted for a kind the table does not route, which is charged as the single call", () => {
    expect(estimateOf({ questions: [rating("s", "how polite")] })).toEqual({ outcome: "unrouted" });
    expect(estimateOf({ questions: [Q, rating("s", "how polite")] })).toEqual({
      outcome: "unrouted",
    });
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("plans a kind the table routes on that kind's slot, and shares a first send of two kinds", () => {
    const table = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
    const score = rating("s", "how polite");
    const scoreTokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: [score] });

    const estimate = estimateOf({ table, questions: [score] });

    // The score kind's default balanced slot sends decision-a first, as a decision leg.
    expect(estimate).toMatchObject({ outcome: "estimated", judgedTokens: scoreTokens });
    expect(priceOf(estimate)).toBeCloseTo(
      (Math.round(scoreTokens * 0.1 * 1_000) * MARKUP) / 1e9,
      12,
    );
    // Both kinds send decision-a first, so the router sends it once with both questions.
    const together = estimateInstantEvalRequestTokens({ text: TEXT, questions: [Q, score] });
    const mixed = estimateOf({ table, questions: [Q, score] });
    expect(mixed).toMatchObject({ outcome: "estimated", judgedTokens: together });
    expect(priceOf(mixed)).toBeCloseTo((Math.round(together * 0.1 * 1_000) * MARKUP) / 1e9, 12);
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("is unrouted for no question", () => {
    expect(estimateOf({ questions: [] })).toEqual({ outcome: "unrouted" });
  });

  /** @scenario "A routed call is estimated from the deployed table and prices, whatever it asks" */
  it("prices an LLM answer at the output tokens its backend's prices name", () => {
    const { system, user, tool } = instantEvalLlmJudgePromptOf({
      job: "llm_judge",
      question: Q,
      text: TEXT,
    });
    const inputTokens = estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) });
    const llm = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 };
    const pricing = {
      ...PRICING,
      backends: { ...PRICING.backends, "llm-b": { ...llm, expectedOutputTokens: 60 } },
    };

    expect(priceOf(estimateOf({ mode: "accurate", pricing }))).toBeCloseTo(
      (Math.round((inputTokens * 1 + 60 * 5) * 1_000) * MARKUP) / 1e9,
      12,
    );
  });

  /** @scenario "An LLM asked how sure it is is estimated with the longer prompt it is sent" */
  it("counts the sureness prompt of an LLM primary that escalates, and of no other", () => {
    const base = syntheticRouteTable();
    const entry = { primary: "llm-b", escalateTo: "llm-a", threshold: 0.6 };
    const table = instantEvalJudgeRouteTableSchema.parse({
      ...base,
      routes: {
        ...base.routes,
        llm_judge: {
          ...base.routes.llm_judge,
          short: { instant: entry, balanced: entry, accurate: { primary: "llm-b" } },
        },
      },
    });
    const tokensOf = (asksSureness: boolean) => {
      const { system, user, tool } = instantEvalLlmJudgePromptOf({
        job: "llm_judge",
        question: Q,
        text: TEXT,
        asksSureness,
      });
      return estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) });
    };
    const priceAt = (inputTokens: number) =>
      (Math.round((inputTokens * 1 + 256 * 5) * 1_000) * MARKUP) / 1e9;

    const compared = estimateOf({ table, mode: "balanced" });
    const alone = estimateOf({ table, mode: "accurate" });

    expect(tokensOf(true)).toBeGreaterThan(tokensOf(false));
    expect(compared).toMatchObject({ outcome: "estimated", judgedTokens: tokensOf(true) });
    expect(priceOf(compared)).toBeCloseTo(priceAt(tokensOf(true)), 12);
    expect(alone).toMatchObject({ outcome: "estimated", judgedTokens: tokensOf(false) });
    expect(priceOf(alone)).toBeCloseTo(priceAt(tokensOf(false)), 12);
  });

  /** @scenario "The expected answer length changes the estimate and never the charge" */
  it("reads prices with and without the expected answer length, and charges both the same", () => {
    const llm = { usdPerMillionInputTokens: 1, usdPerMillionOutputTokens: 5 };
    const parse = (backend: object) =>
      instantEvalJudgeRoutePricingSchema.parse({ version: "test", backends: { "llm-b": backend } });
    const without = parse(llm);
    const named = parse({ ...llm, expectedOutputTokens: 60 });
    const chargeOf = (pricing: InstantEvalJudgeRoutePricing) => ({
      charged: instantEvalJudgeCallCostOf({
        backend: "llm-b",
        inputTokens: 1_000,
        outputTokens: 400,
        pricing,
      }),
      held: instantEvalJudgeSendWorstCaseNanoUsd({
        backend: "llm-b",
        table: syntheticRouteTable(),
        pricing,
        job: "llm_judge",
        text: TEXT,
        questions: [Q],
      }),
    });

    expect(without.backends["llm-b"]).not.toHaveProperty("expectedOutputTokens");
    expect(chargeOf(named)).toEqual(chargeOf(without));
    expect(chargeOf(named).charged).toEqual({ outcome: "priced", costNanoUsd: 3_000_000 });
    expect(priceOf(estimateOf({ mode: "accurate", pricing: named }))).toBeLessThan(
      priceOf(estimateOf({ mode: "accurate", pricing: without })),
    );
  });

  /** @scenario "A routed call is estimated from the deployed table and prices, whatever it asks" */
  it("prices a search call by its own slot, and follows a change of price", () => {
    const dearer: InstantEvalJudgeRoutePricing = {
      ...PRICING,
      backends: Object.fromEntries(
        Object.entries(PRICING.backends).map(([name, price]) => [
          name,
          {
            usdPerMillionInputTokens: price.usdPerMillionInputTokens * 2,
            usdPerMillionOutputTokens: price.usdPerMillionOutputTokens * 2,
          },
        ]),
      ),
    };
    const estimate = estimateOf({ route: SEARCH_ROUTE });

    expect(priceOf(estimate)).toBeGreaterThan(0);
    expect(priceOf(estimateOf({ route: SEARCH_ROUTE, pricing: dearer }))).toBeCloseTo(
      priceOf(estimate) * 2,
      8,
    );
  });

  /** @scenario "A routed call is estimated from the deployed table and prices, whatever it asks" */
  it.each([SEARCH_ROUTE, { job: "llm_judge", mode: "accurate" } as const])(
    "prices a guardrail as the same check run directly, for $job",
    (route) => {
      const estimate = estimateOf({ route: { ...route, isGuardrail: true } });

      expect(priceOf(estimate)).toBeGreaterThan(0);
      expect(estimate).toEqual(estimateOf({ route }));
    },
  );

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("counts the text once in a decision leg, however many questions it asks", () => {
    const questions = Array.from({ length: 21 }, (_, at) => ({ ...Q, id: `q${at}` }));

    expect(estimateOf({ questions })).toMatchObject({
      outcome: "estimated",
      judgedTokens: estimateInstantEvalRequestTokens({ text: TEXT, questions }),
    });
  });

  describe("given a backend that is switched off", () => {
    type Table = ReturnType<typeof syntheticRouteTable>;
    const tableOf = ({
      backends,
      entry,
    }: {
      backends: Table["backends"];
      entry: Table["routes"]["llm_judge"][string]["instant"];
    }): Table => {
      const base = syntheticRouteTable();
      return {
        ...base,
        backends: { ...base.backends, ...backends },
        routes: {
          ...base.routes,
          llm_judge: { ...base.routes.llm_judge, short: { instant: entry } },
        },
      };
    };
    const off = { ...syntheticRouteTable().backends["decision-a"]!, enabled: false };
    const tokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: [Q] });

    /** @scenario "A switched-off backend is estimated as the one that answers for it" */
    it("prices the primary's first enabled fallback", () => {
      const table = tableOf({
        backends: { "decision-a": { ...off, fallbacks: ["decision-b"] } },
        entry: { primary: "decision-a" },
      });

      const estimate = estimateOf({ table, mode: "instant" });

      expect(estimate).toMatchObject({ outcome: "estimated", judgedTokens: tokens });
      expect(priceOf(estimate)).toBeCloseTo((Math.round(tokens * 0.05 * 1_000) * MARKUP) / 1e9, 12);
    });

    /** @scenario "A switched-off backend is estimated as the one that answers for it" */
    it("prices a fallback that two switched-off steps share once", () => {
      const spareOnly = { ...off, fallbacks: ["decision-b"] };
      const steps = [{ backend: "decision-a", threshold: 0.3 }, { backend: "llm-a" }];
      const table = tableOf({
        backends: { "decision-a": spareOnly, "llm-a": spareOnly },
        entry: syntheticRouteTable({ llmJudge: { instant: { steps } } }).routes.llm_judge["short"]!
          .instant,
      });

      expect(estimateOf({ table, mode: "instant" })).toMatchObject({
        outcome: "estimated",
        judgedTokens: tokens,
      });
    });

    /** @scenario "A switched-off backend is estimated as the one that answers for it" */
    it("prices the escalation when no first leg can be asked, without the sureness words", () => {
      const table = tableOf({
        backends: { "decision-a": { ...off, fallbacks: [] } },
        entry: { primary: "decision-a", escalateTo: "llm-b", threshold: 0.6 },
      });

      expect(estimateOf({ table, mode: "instant" })).toEqual(estimateOf({ mode: "accurate" }));
    });

    /** @scenario "An LLM asked how sure it is is estimated with the longer prompt it is sent" */
    it("prices a middle step that answers first with the sureness words", () => {
      const steps = [
        { backend: "decision-a", threshold: 0.3 },
        { backend: "llm-b", threshold: 0.6 },
        { backend: "llm-a", expectedShare: 1e-9 },
      ];
      const firstOff = (listed: unknown[]) =>
        estimateOf({
          mode: "instant",
          table: tableOf({
            backends: { "decision-a": { ...off, fallbacks: [] } },
            entry: syntheticRouteTable({ llmJudge: { instant: { steps: listed } } }).routes
              .llm_judge["short"]!.instant,
          }),
        });
      const entry = { primary: "llm-b", escalateTo: "llm-a", threshold: 0.6 };
      const compared = estimateOf({ table: tableOf({ backends: {}, entry }), mode: "instant" });
      const asLast = firstOff([steps[0], { backend: "llm-b" }]);

      expect(asLast).toEqual(estimateOf({ mode: "accurate" }));
      expect(priceOf(compared)).toBeGreaterThan(priceOf(asLast));
      expect(priceOf(firstOff(steps))).toBeCloseTo(priceOf(compared), 8);
    });

    /** @scenario "A switched-off backend is estimated as the one that answers for it" */
    it("prices the escalation and no gate for a gated entry whose gate is off", () => {
      const { backends, routes } = gatedRouteTable();
      const gateOff = { ...backends["gate-a"]!, enabled: false };
      const entry = routes.llm_judge["all"]!.balanced!;
      const table = tableOf({ backends: { "gate-a": gateOff }, entry });
      const { system, user, tool } = instantEvalLlmJudgePromptOf({
        job: "llm_judge",
        question: Q,
        text: TEXT,
      });

      const estimate = estimateOf({ table, mode: "instant" });

      // One LLM request and nothing else: no gate request is counted beside it.
      expect(estimate).toEqual({
        ...estimateOf({ mode: "accurate" }),
        judgedTokens: estimateJudgedTextTokens({ text: system + user + JSON.stringify(tool) }),
      });
    });

    /** @scenario "A switched-off backend is estimated as the one that answers for it" */
    it("is unpriced when nothing can answer, or when the backend that answers has no price", () => {
      const table = tableOf({
        backends: { "decision-a": { ...off, fallbacks: [] } },
        entry: { primary: "decision-a" },
      });
      const { "decision-a": _, ...backends } = PRICING.backends;

      expect(estimateOf({ table, mode: "instant" })).toMatchObject({ outcome: "unpriced" });
      expect(estimateOf({ pricing: { ...PRICING, backends } })).toEqual({
        outcome: "unpriced",
        judgedTokens: tokens,
      });
    });
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("counts the gate once per question, then the primary once for them all", () => {
    const second = { ...Q, id: "q2", instructions: "is the user rude" };
    const gatedPricing: InstantEvalJudgeRoutePricing = {
      version: "test",
      backends: {
        ...PRICING.backends,
        "gate-a": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 0 },
      },
    };
    const gateTokens = (question: InstantEvalQuestion) =>
      estimateInstantEvalRequestTokens({
        text: instantEvalJudgeGateInputOf({
          job: "llm_judge",
          task: question.instructions,
          text: TEXT,
        }),
        questions: [instantEvalJudgeGateQuestionOf({ name: "difficulty_v1", id: question.id })],
      });
    const asked = [Q, second];
    const primaryTokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: asked });
    const costNanoUsd = asked.reduce(
      (sum, question) => sum + Math.round(gateTokens(question) * 0.05 * 1_000),
      Math.round(primaryTokens * 0.1 * 1_000),
    );

    const estimate = estimateOf({
      table: gatedRouteTable(),
      pricing: gatedPricing,
      questions: asked,
    });

    expect(estimate).toMatchObject({
      outcome: "estimated",
      judgedTokens: asked.reduce((sum, question) => sum + gateTokens(question), primaryTokens),
    });
    expect(priceOf(estimate)).toBeCloseTo((costNanoUsd * MARKUP) / 1e9, 12);
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("counts both backends of a pair, each sent once for all questions", () => {
    const second = { ...Q, id: "q2", instructions: "is the user rude" };
    const asked = [Q, second];
    const together = estimateInstantEvalRequestTokens({ text: TEXT, questions: asked });
    // instant mode on a short text pairs the two decision models.
    const costNanoUsd = Math.round(together * 0.1 * 1_000) + Math.round(together * 0.05 * 1_000);

    const estimate = estimateOf({ mode: "instant", questions: asked });

    expect(estimate).toMatchObject({
      outcome: "estimated",
      judgedTokens: 2 * together,
    });
    expect(priceOf(estimate)).toBeCloseTo((costNanoUsd * MARKUP) / 1e9, 12);
  });

  /** @scenario "A routed LLM judge call is estimated at the price it would be charged" */
  it("prices no output for a decision or single-send leg, whatever its output rate", () => {
    const withOutputRates: InstantEvalJudgeRoutePricing = {
      version: "test",
      backends: {
        ...PRICING.backends,
        "decision-a": { usdPerMillionInputTokens: 0.1, usdPerMillionOutputTokens: 50 },
        "decision-b": { usdPerMillionInputTokens: 0.05, usdPerMillionOutputTokens: 50 },
      },
    };

    const estimate = estimateOf({ mode: "instant", pricing: withOutputRates });

    expect(priceOf(estimate)).toBeCloseTo(priceOf(estimateOf({ mode: "instant" })), 12);
  });

  /** @scenario "A route of steps is estimated at the share of calls each step gets" */
  it("prices a later step on the full text, whatever view the first step reads", () => {
    const steps = [{ backend: "decision-a", threshold: 0.3 }, { backend: "decision-b" }];
    const allowedKinds = { text: ["decisions", "jev"], tools: [] };
    const table = syntheticRouteTable({
      backends: { "decision-a": { kind: "decisions", model: "decision-model-a" } },
      inputViews: { default: "text", byCategory: {}, allowedKinds },
      llmJudge: { instant: { steps } },
    });
    const views = { text: "late" };
    const tokensOf = (text: string) => estimateInstantEvalRequestTokens({ text, questions: [Q] });

    expect(
      estimateOf({ table, route: { job: "llm_judge", mode: "instant", views } }),
    ).toMatchObject({ judgedTokens: tokensOf("late") + tokensOf(TEXT) });
  });

  /** @scenario "A route of steps is estimated at the share of calls each step gets" */
  it("adds each later step at its expected share, and at every call where it names none", () => {
    const withSteps = (shares: { second?: number; third?: number }) => {
      const steps = [
        { backend: "decision-a", threshold: 0.3 },
        { backend: "decision-b", threshold: 0.6, expectedShare: shares.second },
        { backend: "llm-a", expectedShare: shares.third },
      ];
      const table = syntheticRouteTable({
        backends: { "decision-a": { kind: "decisions", model: "decision-model-a" } },
        llmJudge: { instant: { steps } },
      });
      return priceOf(estimateOf({ mode: "instant", table }));
    };
    const alone = (primary: string) =>
      priceOf(
        estimateOf({
          mode: "instant",
          table: syntheticRouteTable({ llmJudge: { instant: { primary } } }),
        }),
      );
    const [first, second, third] = [alone("decision-a"), alone("decision-b"), alone("llm-a")];

    expect(withSteps({ second: 0.2, third: 0.05 })).toBeCloseTo(
      first + second * 0.2 + third * 0.05,
      8,
    );
    expect(withSteps({})).toBeCloseTo(first + second + third, 8);
  });
});
