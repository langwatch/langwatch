/**
 * The run ceiling the route prices may set (ADR-190 decision 18).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { describe, expect, it } from "vitest";

import { instantEvalJudgeRoutePricingSchema } from "../instant-eval-judge-route.ts";
import { instantEvalRoutedRunCeilingNanoUsd } from "../instant-eval-pricing.ts";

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
