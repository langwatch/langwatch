/**
 * What a routed judge call is expected to be charged before it runs: the planned legs at the
 * route table's prices, priced by the charge's own rules.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  estimateInstantEvalRequestTokens,
  estimateJudgedTextTokens,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  rating,
  syntheticRouteTable,
  SYNTHETIC_KINDS,
  yesNo,
} from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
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
  questions = [Q],
  isCloud = true,
  pricing = PRICING,
  table = syntheticRouteTable(),
}: {
  mode?: "instant" | "balanced" | "accurate";
  questions?: readonly InstantEvalQuestion[];
  isCloud?: boolean;
  pricing?: InstantEvalJudgeRoutePricing;
  table?: ReturnType<typeof syntheticRouteTable>;
} = {}) {
  return instantEvalJudgeRoutedEstimateOf({
    route: { job: "llm_judge", ...(mode ? { mode } : {}) },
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
  it("plans a kind the table routes on that kind's slot, one plan per kind", () => {
    const table = syntheticRouteTable({ kinds: SYNTHETIC_KINDS });
    const score = rating("s", "how polite");
    const scoreTokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: [score] });
    const yesNoTokens = estimateInstantEvalRequestTokens({ text: TEXT, questions: [Q] });

    const estimate = estimateOf({ table, questions: [score] });

    // The score kind's default balanced slot sends decision-a first, as a decision leg.
    expect(estimate).toMatchObject({ outcome: "estimated", judgedTokens: scoreTokens });
    expect(priceOf(estimate)).toBeCloseTo(
      (Math.round(scoreTokens * 0.1 * 1_000) * MARKUP) / 1e9,
      12,
    );
    const mixed = estimateOf({ table, questions: [Q, score] });
    expect(mixed).toMatchObject({ outcome: "estimated", judgedTokens: yesNoTokens + scoreTokens });
  });
});
