/**
 * A Gemini decisions backend in a route table: what boot says of it, and that the GD2-first table
 * checks clean and plans it first for a balanced scenario judgement.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-gemini-decisions.feature
 */
import {
  instantEvalJudgeRoutePricingSchema,
  instantEvalJudgeRouteTableSchema,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import pricingFixture from "../../__tests__/gd2-first-pricing.fixture.json" with { type: "json" };
import tableFixture from "../../__tests__/gd2-first-route-table.fixture.json" with { type: "json" };
import { yesNo } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  instantEvalJudgeRouteBootIssues,
  instantEvalJudgeRouteGatewayGaps,
} from "../instant-eval-judge-route-boot.rules.ts";
import { instantEvalJudgeRoutePlanOf } from "../instant-eval-judge-route.rules.ts";

const table = instantEvalJudgeRouteTableSchema.parse(tableFixture);
const pricing = instantEvalJudgeRoutePricingSchema.parse(pricingFixture);

describe("the GD2-first route table", () => {
  /** @scenario "A Gemini decisions backend without the gateway starts with that leg shut" */
  it("names the backend as a gap, never a boot issue, when no gateway is asked for", () => {
    const gaps = instantEvalJudgeRouteGatewayGaps({ table, isGatewayOn: false });

    expect(gaps).toEqual([
      expect.stringContaining("backend gd2_scenario: a Gemini decisions model needs the gateway"),
    ]);
    expect(gaps[0]).toContain("INSTANT_EVAL_GATEWAY_BASE_URL");
    expect(instantEvalJudgeRouteBootIssues({ table, pricing, isHeld: () => true })).toEqual([]);
  });

  /** @scenario "The GD2-first table routes through its Gemini backend" */
  it("checks clean with the gateway on", () => {
    expect(instantEvalJudgeRouteBootIssues({ table, pricing, isHeld: () => true })).toEqual([]);
    expect(instantEvalJudgeRouteGatewayGaps({ table, isGatewayOn: true })).toEqual([]);
  });

  /** @scenario "The GD2-first table routes through its Gemini backend" */
  it("plans the Gemini decisions backend first for a balanced scenario judgement", () => {
    const plan = instantEvalJudgeRoutePlanOf({
      route: { job: "scenario_judge", mode: "balanced", tokens: 900 },
      text: "user: late",
      questions: [yesNo("q", "is the user upset")],
      table,
    });

    expect(plan.primary).toBe("gd2_scenario");
    expect(table.backends.gd2_scenario).toMatchObject({
      kind: "decisions",
      model: "gemini-decision-2",
    });
  });

  it("leaves a non-Gemini decisions backend alone when the gateway is off", () => {
    const withoutGemini = instantEvalJudgeRouteTableSchema.parse({
      ...tableFixture,
      backends: { ...tableFixture.backends, gd2_scenario: { kind: "jev", timeoutMs: 30000 } },
    });

    expect(instantEvalJudgeRouteGatewayGaps({ table: withoutGemini, isGatewayOn: false })).toEqual(
      [],
    );
  });
});
