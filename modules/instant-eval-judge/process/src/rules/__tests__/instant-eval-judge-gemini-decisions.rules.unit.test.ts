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
  instantEvalJudgeRouteIssuesOf,
  instantEvalJudgeRouteTableWithout,
} from "../instant-eval-judge-route-boot.rules.ts";
import { instantEvalJudgeRoutePlanOf } from "../instant-eval-judge-route.rules.ts";

/** The route issues' messages, in order. */
function routeMessagesOf(input: Parameters<typeof instantEvalJudgeRouteIssuesOf>[0]): string[] {
  return instantEvalJudgeRouteIssuesOf(input).map((issue) => issue.message);
}

const table = instantEvalJudgeRouteTableSchema.parse(tableFixture);
const pricing = instantEvalJudgeRoutePricingSchema.parse(pricingFixture);

/** Every key held but no gateway: only a Gemini decisions model goes unheld. */
const isHeldWithoutGateway = (backend: (typeof table.backends)[string]) =>
  !(backend.kind === "decisions" && backend.model?.startsWith("gemini-"));

describe("the GD2-first route table", () => {
  /** @scenario "A Gemini decisions backend without the gateway starts with that leg shut" */
  it("names a Gemini decisions backend nothing holds as needing the gateway, and switches it off", () => {
    const issues = instantEvalJudgeRouteIssuesOf({ table, pricing, isHeld: isHeldWithoutGateway });

    expect(issues).toEqual([
      {
        backend: "gd2_scenario",
        problem: "route_needs_gateway",
        message: expect.stringContaining(
          "backend gd2_scenario: a Gemini decisions model needs the gateway",
        ),
      },
    ]);
    expect(issues[0]?.message).toContain("INSTANT_EVAL_GATEWAY_BASE_URL");
    const routable = instantEvalJudgeRouteTableWithout({ table, backends: ["gd2_scenario"] });
    expect(routable.backends.gd2_scenario?.enabled).toBe(false);
    expect(routable.backends.decisions?.enabled).toBe(true);
  });

  /** @scenario "The GD2-first table routes through its Gemini backend" */
  it("checks clean with the gateway on", () => {
    expect(routeMessagesOf({ table, pricing, isHeld: () => true })).toEqual([]);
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

    expect(
      routeMessagesOf({ table: withoutGemini, pricing, isHeld: isHeldWithoutGateway }),
    ).toEqual([]);
  });
});
