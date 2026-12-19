/**
 * Once a deployment configures a route table, a call with no route takes the search route and
 * is never resent to the hosted classifier.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { SEARCH_ROUTE } from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  call,
  routedHoldHarness,
} from "../../__tests__/support/instant-eval-judge-routed-hold.test-fakes.ts";

const OVER_THE_DOLLAR = 900_000_000;

describe("given a deployment whose route table is configured", () => {
  /** @scenario "With a configured route table, a call with no route takes the search route" */
  it("judges a call with no route on the search route, never the classifier", async () => {
    const { service, decisions, classifier, seed } = routedHoldHarness({
      usageBilled: true,
      defaultRoute: SEARCH_ROUTE,
    });
    await seed();

    const answer = await service.judge(call);

    expect(answer).toMatchObject({ outcome: "judged" });
    expect(decisions).toHaveBeenCalledTimes(1);
    expect(classifier).not.toHaveBeenCalled();
  });

  /** @scenario "With a configured route table, a call with no route takes the search route" */
  it("classifies a call with no route on the search route", async () => {
    const { service, decisions, classifier } = routedHoldHarness({ defaultRoute: SEARCH_ROUTE });

    await service.classifyOnce(call);

    expect(decisions).toHaveBeenCalledTimes(1);
    expect(classifier).not.toHaveBeenCalled();
  });

  /** @scenario "With a configured route table, a call with no route takes the search route" */
  it("refuses a plan that does not fit the dollar instead of resending it to the classifier", async () => {
    const { service, decisions, classifier, seed } = routedHoldHarness({
      searchCeilingNanoUsd: OVER_THE_DOLLAR,
      defaultRoute: SEARCH_ROUTE,
    });
    await seed();

    const answer = await service.judge(call);

    expect(answer).toMatchObject({ outcome: "refused" });
    expect(decisions).not.toHaveBeenCalled();
    expect(classifier).not.toHaveBeenCalled();
  });
});
