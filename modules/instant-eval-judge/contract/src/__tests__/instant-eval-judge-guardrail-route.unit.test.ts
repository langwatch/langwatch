/**
 * The route table's guardrail key and the route prices' run ceiling (ADR-190 decision 18).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { describe, expect, it } from "vitest";

import {
  INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
} from "../instant-eval-judge-route.ts";
import { instantEvalRoutedRunCeilingNanoUsd } from "../instant-eval-pricing.ts";

const issuesOf = (guardrail: unknown): string[] => {
  const parsed = instantEvalJudgeRouteTableSchema.safeParse({
    ...INSTANT_EVAL_JUDGE_DEFAULT_ROUTE_TABLE,
    guardrail,
  });
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

describe("given a route table with a guardrail key", () => {
  /** @scenario "A table's guardrail backend is checked at start" */
  it("accepts a known backend and refuses an unknown one, naming it", () => {
    expect(issuesOf({ backend: "jev" })).toEqual([]);
    expect(issuesOf({ backend: "missing" })).toEqual(["guardrail: unknown backend missing"]);
  });
});

describe("given a routed run's cost ceiling", () => {
  /** @scenario "The deployed prices may set the rates of a routed run's maximum" */
  it("keeps the shipped token rate when the prices name none", () => {
    expect(
      instantEvalRoutedRunCeilingNanoUsd({
        judgedTokens: 1_000_000,
        askedQuestions: 500,
        oneRowHeadroomNanoUsd: 7,
      }),
    ).toBe(150_000_007);
  });

  /** @scenario "The deployed prices may set the rates of a routed run's maximum" */
  it("adds the prices' token rate and their amount per question asked", () => {
    const { searchCeiling } = instantEvalJudgeRoutePricingSchema.parse({
      version: "t",
      backends: {},
      searchCeiling: { usdPerMillionTokens: 0.2, usdPerMillionQuestions: 100 },
    });

    expect(
      instantEvalRoutedRunCeilingNanoUsd({
        judgedTokens: 1_000_000,
        askedQuestions: 500,
        oneRowHeadroomNanoUsd: 0,
        rates: searchCeiling,
      }),
    ).toBe(250_000_000);
  });
});
