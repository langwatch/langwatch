/**
 * When a routed single call's whole plan is not what is held: other callers, a plan that does not
 * fit and so runs unrouted, and a hold store that fails (ADR-190 decision 14).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import {
  INSTANT_EVAL_FREE_BUDGET_USD,
  instantEvalSkipped,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it, vi } from "vitest";

import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  answered,
  call,
  HELD_NANO,
  MARKUP,
  ORGANIZATION_ID,
  overriding,
  PRIMARY_COST_NANO,
  routed,
  routedHoldHarness,
  ROUTE_PRICING,
  routedPair,
  UNROUTED_HELD_NANO,
} from "../../__tests__/support/instant-eval-judge-routed-hold.test-fakes.ts";
import { instantEvalJudgeRouteTableWithout } from "../../rules/instant-eval-judge-route-boot.rules.ts";

const DOLLAR_NANO = INSTANT_EVAL_FREE_BUDGET_USD * 1_000_000_000;
const OVER_THE_DOLLAR = 900_000_000;
const REFUSED = { outcome: "refused", code: "instant_eval_free_budget_exhausted" };

describe("given a call the whole plan is not held for", () => {
  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it("takes no hold for an organization the meter bills, and sends the call routed", async () => {
    const { service, decisions, store, seed } = routedHoldHarness({ usageBilled: true });
    const reserve = vi.spyOn(store, "reserve");
    await seed();

    const answer = await service.judge(routed);

    expect(answer).not.toHaveProperty("isRouteDropped");
    expect(decisions).toHaveBeenCalledTimes(1);
    expect(reserve).not.toHaveBeenCalled();
  });

  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it("holds the classifier's worst case alone when no route is sent, as with the flag off", async () => {
    const { service, decisions, store, seed } = routedHoldHarness();
    const reserve = vi.spyOn(store, "reserve");
    await seed();

    const answer = await service.judge(call);

    expect(answer).not.toHaveProperty("isRouteDropped");
    expect(decisions).not.toHaveBeenCalled();
    expect(reserve.mock.calls[0]?.[0].nanoUsd).toBe(UNROUTED_HELD_NANO);
  });

  /** @scenario "Only a routed search call of a free organization holds its whole plan" */
  it.each([
    ["the route is another job's", { ...call, route: { job: "llm_judge" } } as const, {}],
    ["the leaf names no worst case", routed, { searchCeilingNanoUsd: null }],
  ])("leaves each send to hold itself when %s", async (_, input, options) => {
    const { service, decisions, store, seed } = routedHoldHarness(options);
    const reserve = vi.spyOn(store, "reserve");
    await seed();
    const heldBeforeTheSend: number[] = [];
    decisions.mockImplementation(() => {
      heldBeforeTheSend.push(...reserve.mock.calls.map(([{ nanoUsd }]) => nanoUsd));
      return answered();
    });

    await service.judge(input);

    // One send's worst case, never the plan's.
    expect(heldBeforeTheSend).toHaveLength(1);
    expect(heldBeforeTheSend[0]).toBeGreaterThan(0);
    expect(heldBeforeTheSend[0]).toBeLessThan(HELD_NANO);
  });
});

describe("given a judge on each of LangWatch Instant's ids, as the call it makes", () => {
  const calls = [
    ["langwatch/instant-preview", call],
    ["langwatch/instant-preview, where every Instant call is routed", routed],
    ["langwatch/instant-evals", { ...call, route: { job: "llm_judge" } } as const],
  ] as const;

  /** @scenario "Either id of LangWatch Instant is stopped and charged alike" */
  it.each(calls)("records one priced spend of the same kind for %s", async (_, input) => {
    const { service, priced, seed } = routedHoldHarness();
    await seed();

    await expect(service.judge(input)).resolves.toMatchObject({ outcome: "judged" });

    expect(priced).toHaveLength(1);
    expect(priced[0]).toMatchObject({
      organizationId: ORGANIZATION_ID,
      projectId: call.projectId,
      priceNanoUsd: expect.any(Number),
    });
    expect(priced[0]!.priceNanoUsd).toBeGreaterThan(0);
  });

  /** @scenario "Either id of LangWatch Instant is stopped and charged alike" */
  it.each(calls)(
    "refuses %s once the free budget is spent, and charges nothing",
    async (_, input) => {
      const { service, priced, seed } = routedHoldHarness();
      await seed({ spentNanoUsd: BigInt(DOLLAR_NANO) });

      await expect(service.judge(input)).resolves.toMatchObject(REFUSED);

      expect(priced).toEqual([]);
    },
  );
});

describe("given a routed call whose plan does not fit the dollar", () => {
  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("holds the unrouted worst case for the call it falls back to", async () => {
    const { service, held, classifier, seed } = routedHoldHarness({
      searchCeilingNanoUsd: OVER_THE_DOLLAR,
    });
    await seed();
    const heldWhileOut: number[] = [];
    classifier.mockImplementation(async () => {
      heldWhileOut.push(await held());
      return answered();
    });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
    expect(heldWhileOut).toEqual([UNROUTED_HELD_NANO]);
  });

  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("keeps the fallback's own skip instead of calling the budget spent", async () => {
    const { service, held, classifier, seed } = routedHoldHarness({
      searchCeilingNanoUsd: OVER_THE_DOLLAR,
    });
    await seed();
    classifier.mockResolvedValue(instantEvalSkipped("classifier_rate_limited"));

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged", priceUsd: 0, isRouteDropped: true });
    expect(await held()).toBe(0);
  });

  /** @scenario "A routed call that does not fit holds the classifier's worst case instead" */
  it("refuses, sending nothing, when not even the unrouted worst case fits", async () => {
    const { service, decisions, classifier, held, seed } = routedHoldHarness();
    await seed({ spentNanoUsd: BigInt(DOLLAR_NANO - UNROUTED_HELD_NANO + 1) });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject(REFUSED);
    expect(decisions).not.toHaveBeenCalled();
    expect(classifier).not.toHaveBeenCalled();
    expect(await held()).toBe(0);
  });

  /** @scenario "A routed call that does not fit is refused where no classifier can answer it" */
  it("refuses, sending nothing and holding nothing, when there is no hosted classifier", async () => {
    const { service, decisions, llm, held, charged, seed } = routedHoldHarness({
      searchCeilingNanoUsd: OVER_THE_DOLLAR,
      hasClassifier: false,
    });
    await seed();

    const answer = await service.judge(routed);

    expect(answer).toMatchObject(REFUSED);
    expect(decisions).not.toHaveBeenCalled();
    expect(llm).not.toHaveBeenCalled();
    expect(charged).toEqual([]);
    expect(await held()).toBe(0);
  });

  /** @scenario "A free organization is admitted for a routed call only if its worst case fits" */
  it("takes no hold, and refuses as before, when the dollar is already spent", async () => {
    const { service, store, seed } = routedHoldHarness();
    const reserve = vi.spyOn(store, "reserve");
    await seed({ spentNanoUsd: BigInt(DOLLAR_NANO) });

    const answer = await service.judge(routed);

    expect(answer).toMatchObject(REFUSED);
    expect(reserve).not.toHaveBeenCalled();
  });
});

describe("given a call that carries no route where no hosted classifier can answer it", () => {
  const defaultRouted = { hasClassifier: false, isDefaultRouted: true };

  /** @scenario "A call that carries no route is held and refused as a routed one where no classifier is" */
  it("holds its whole plan while it is out, then charges what it cost", async () => {
    const { service, decisions, held, charged, seed } = routedHoldHarness(defaultRouted);
    await seed();
    const heldWhileOut: number[] = [];
    decisions.mockImplementation(async () => {
      heldWhileOut.push(await held());
      return answered();
    });

    const answer = await service.judge(call);

    expect(answer).toMatchObject({ outcome: "judged" });
    expect(heldWhileOut).toEqual([HELD_NANO]);
    expect(charged).toEqual([PRIMARY_COST_NANO * MARKUP]);
    expect(await held()).toBe(0);
  });

  /** @scenario "A call that carries no route is held and refused as a routed one where no classifier is" */
  it("refuses, sending nothing, when its whole plan does not fit the dollar", async () => {
    const { service, decisions, llm, held, charged, seed } = routedHoldHarness(defaultRouted);
    await seed({ spentNanoUsd: BigInt(DOLLAR_NANO - HELD_NANO + 1) });

    const answer = await service.judge(call);

    expect(answer).toMatchObject(REFUSED);
    expect(decisions).not.toHaveBeenCalled();
    expect(llm).not.toHaveBeenCalled();
    expect(charged).toEqual([]);
    expect(await held()).toBe(0);
  });
});

describe("given the hold store itself fails", () => {
  const down = () => Promise.reject(new Error("store down"));

  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("fails the routed call before any send, routed or not, and charges nothing", async () => {
    const { service, decisions, classifier, seed, charged } = routedHoldHarness({
      holds: (store) => overriding({ store, replaced: { reserve: down } }),
    });
    await seed();

    await expect(service.judge(routed)).rejects.toThrow("could not hold the free budget");

    expect(decisions).not.toHaveBeenCalled();
    expect(classifier).not.toHaveBeenCalled();
    expect(charged).toEqual([]);
  });

  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("keeps the paid verdict when the hold cannot be settled afterwards", async () => {
    const { service, seed, lines } = routedHoldHarness({
      holds: (store) =>
        overriding({
          store,
          replaced: {
            reserve: (input) => (input.nanoUsd === HELD_NANO ? store.reserve(input) : down()),
          },
        }),
    });
    await seed();

    const answer = await service.judge(routed);

    expect(answer).toMatchObject({ outcome: "judged" });
    expect(lines.findLine("warn", "hold")).toBeDefined();
  });

  /** @scenario "A hold store that fails sends no routed call, and keeps a paid verdict" */
  it("still throws the send's own error, not the store's, when both fail", async () => {
    const { service, decisions, classifier, seed } = routedHoldHarness({
      holds: (store) => overriding({ store, replaced: { release: down } }),
    });
    await seed();
    for (const provider of [decisions, classifier]) {
      provider.mockImplementation(() => {
        throw new Error("backend down");
      });
    }

    await expect(service.judge(routedPair)).rejects.toThrow("backend down");
  });
});

describe("given a routed call whose instant backend was switched off for want of a price", () => {
  /** @scenario "A route table backend this install cannot bill or call is logged and switched off, and the judge starts" */
  it("fails it as not configured, never as a refused cost hold, and sends nothing to it", async () => {
    const offAndUnpriced = instantEvalJudgeRouteTableWithout({
      table: syntheticRouteTable(),
      backends: ["decision-a"],
    });
    const { "decision-a": _unpriced, ...priced } = ROUTE_PRICING.backends;
    const { service, decisions, seed } = routedHoldHarness({
      table: offAndUnpriced,
      routePricing: { version: "test", backends: priced },
    });
    await seed();

    const answer = await service.judge({ ...call, route: { job: "llm_judge", mode: "instant" } });

    expect(decisions).not.toHaveBeenCalled();
    expect(JSON.stringify(answer)).not.toContain("cost_ceiling");
  });
});
