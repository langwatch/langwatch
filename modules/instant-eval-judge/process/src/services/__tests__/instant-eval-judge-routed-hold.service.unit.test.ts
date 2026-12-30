/**
 * A free organization's routed single call holds its whole plan's worst case before anything is
 * sent, then settles or releases it, over the real router (ADR-190 decision 14).
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import { describe, expect, it, vi } from "vitest";

import { syntheticRouteTable } from "../../__tests__/support/instant-eval-judge-route.test-fakes.ts";
import {
  answered,
  call,
  gate,
  HELD_NANO,
  MARKUP,
  ORGANIZATION_ID,
  PRIMARY_COST_NANO,
  ROUTE_PRICING,
  routed,
  routedHoldHarness,
  routedPair,
} from "../../__tests__/support/instant-eval-judge-routed-hold.test-fakes.ts";
import { hangUntilAborted } from "../../__tests__/support/instant-eval-judge-router.test-fakes.ts";
import { INSTANT_EVAL_JUDGE_HOLD_TTL_MS } from "../../rules/instant-eval-judge-hold.rules.ts";
import { instantEvalJudgeSearchCallOf } from "../../rules/instant-eval-judge-search-call.rules.ts";

const down = () => {
  throw new Error("backend down");
};

describe("given a free organization with room for one routed call's worst case", () => {
  describe("when several routed calls arrive together", () => {
    /** @scenario "Concurrent routed calls of a free organization share the dollar" */
    it("sends exactly one routed, answers the rest unrouted and refuses none", async () => {
      const { service, decisions, classifier, held, seed } = routedHoldHarness();
      await seed();
      const inFlight = gate();
      decisions.mockImplementation(async () => {
        await inFlight.opened;
        return answered();
      });

      const answers = Promise.all(Array.from({ length: 5 }, () => service.judge(routed)));
      await vi.waitFor(() => expect(classifier).toHaveBeenCalledTimes(4));
      expect(decisions).toHaveBeenCalledTimes(1);
      // The four unrouted charges landed and dropped their holds: the routed worst case is left.
      await vi.waitFor(async () => expect(await held()).toBe(HELD_NANO));
      inFlight.open();
      const settled = await answers;

      expect(settled.map(({ outcome }) => outcome)).toEqual(Array(5).fill("judged"));
      expect(settled.filter((answer) => "isRouteDropped" in answer)).toHaveLength(4);
      expect(decisions).toHaveBeenCalledTimes(1);
      expect(classifier).toHaveBeenCalledTimes(4);
    });

    /** @scenario "Concurrent routed calls of a free organization share the dollar" */
    it("holds whatever the dollar leaves, so every call that fits is routed together", async () => {
      const { service, decisions, classifier, seed } = routedHoldHarness({
        searchCeilingNanoUsd: 100_000_000,
      });
      await seed();
      const inFlight = gate();
      decisions.mockImplementation(async () => {
        await inFlight.opened;
        return answered();
      });

      const answers = Promise.all(Array.from({ length: 6 }, () => service.judge(routed)));
      // 0.5 USD left holds three calls of 0.13 USD (0.39), and the other three fall back.
      await vi.waitFor(() => expect(classifier).toHaveBeenCalledTimes(3));
      inFlight.open();
      await answers;

      expect(decisions).toHaveBeenCalledTimes(3);
    });
  });

  describe("when a run holds part of the dollar", () => {
    /** @scenario "A routed single call counts the holds the runs and queries took" */
    it("counts that hold, so a call that no longer fits is answered unrouted", async () => {
      const { service, decisions, classifier, store, seed } = routedHoldHarness();
      await seed();
      await store.reserve({
        organizationId: ORGANIZATION_ID,
        holdId: "run_a",
        nanoUsd: 200_000_000,
        limitNanoUsd: 500_000_000,
        ttlMs: 60_000,
      });

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged", isRouteDropped: true });
      expect(decisions).not.toHaveBeenCalled();
      expect(classifier).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a routed call is answered", () => {
    /** @scenario "A routed single call settles its hold to the real charge" */
    it("lowers the hold to the real charge, which stands until its spend row lands", async () => {
      const { service, held, seed, landRows } = routedHoldHarness({ isSpendRowLate: true });
      await seed();

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({ outcome: "judged" });
      expect(await held()).toBe(PRIMARY_COST_NANO * MARKUP);
      await landRows();
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call settles its hold to the real charge" */
    it("fits a following routed call once the first has settled to its small charge", async () => {
      const { service, decisions, seed } = routedHoldHarness();
      await seed();

      await service.judge(routed);
      const second = await service.judge(routed);

      expect(decisions).toHaveBeenCalledTimes(2);
      expect(second).not.toHaveProperty("isRouteDropped");
    });
  });

  describe("when the routed call does not end in a charge", () => {
    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when every send throws", async () => {
      const { service, decisions, classifier, held, seed } = routedHoldHarness();
      await seed();
      for (const provider of [decisions, classifier]) provider.mockImplementation(down);

      await expect(service.judge(routedPair)).rejects.toThrow("backend down");

      expect(decisions).toHaveBeenCalledTimes(1);
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when the caller aborts before any leg was paid", async () => {
      const { service, decisions, held, seed } = routedHoldHarness();
      await seed();
      const caller = new AbortController();
      decisions.mockImplementation((_, signal) => {
        const hung = hangUntilAborted<ReturnType<typeof answered>>(signal);
        caller.abort();
        return hung;
      });

      const stopped = service.judge({ ...routed, signal: caller.signal });

      await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call releases its hold when it fails or is skipped" */
    it("releases the hold when the call is skipped and billed nothing", async () => {
      const { service, decisions, llm, held, seed } = routedHoldHarness({ hasClassifier: false });
      await seed();
      decisions.mockImplementation(down);
      llm.mockReturnValue({
        outcome: "skipped",
        reason: "classifier_failed",
        inputTokens: 0,
        outputTokens: 0,
      });

      const answer = await service.judge(routed);

      expect(answer).toMatchObject({
        outcome: "judged",
        priceUsd: 0,
        judgement: { skippedReason: "classifier_failed" },
      });
      expect(await held()).toBe(0);
    });

    /** @scenario "A routed single call settles its hold to the real charge" */
    it("settles a stop after paid legs to what those legs were charged", async () => {
      const { service, decisions, llm, held, seed } = routedHoldHarness({ isSpendRowLate: true });
      await seed();
      const caller = new AbortController();
      decisions.mockReturnValue(answered({ probability: 0.5 }));
      llm.mockImplementation((_, signal) => {
        const hung = hangUntilAborted<never>(signal);
        caller.abort();
        return hung;
      });

      const stopped = service.judge({ ...routed, signal: caller.signal });

      await expect(stopped).rejects.toMatchObject({ costNanoUsd: PRIMARY_COST_NANO });
      expect(await held()).toBe(PRIMARY_COST_NANO * MARKUP);
    });
  });

  describe("when the plan is held at the leaf's own ceiling", () => {
    /** @scenario "A routed single call's hold is never below its charge" */
    it.each([
      ["the primary answers surely", 0.02, 100, 100],
      ["the escalation is asked", 0.5, 100, 100],
      ["each send bills its worst case", 0.5, 1_100, 8_000],
    ])("holds at least the charge when %s", async (_, probability, inputTokens, outputTokens) => {
      const search = instantEvalJudgeSearchCallOf({
        table: syntheticRouteTable(),
        pricing: ROUTE_PRICING,
        isCloud: true,
        text: call.text,
        questions: call.questions,
      });
      if (search.outcome !== "routed") throw new Error("the table is expected to route");
      const { service, decisions, llm, store, charged, seed } = routedHoldHarness({
        searchCeilingNanoUsd: search.ceilingNanoUsd,
      });
      decisions.mockReturnValue(answered({ probability, inputTokens }));
      llm.mockReturnValue({ outcome: "answered", verdict: true, inputTokens, outputTokens });
      const reserve = vi.spyOn(store, "reserve");
      await seed();

      const judged = await service.judge(routed);

      // The settle at the end reserves the charge itself, so only holds before a send count.
      const held = reserve.mock.calls.filter(([{ isHeldOnly }]) => !isHeldOnly);
      expect(judged).toMatchObject({ outcome: "judged" });
      expect(judged).not.toHaveProperty("isRouteDropped");
      expect(held).toHaveLength(1);
      expect(charged[0]).toBeGreaterThan(0);
      expect(held[0]?.[0].nanoUsd).toBeGreaterThanOrEqual(charged[0]!);
    });
  });

  describe("when the process dies with the call in the air", () => {
    /** @scenario "A routed single call's hold lapses when its process dies" */
    it("lets the hold lapse by itself, and a later routed call fits again", async () => {
      const { service, decisions, held, seed, clock } = routedHoldHarness();
      await seed();
      decisions.mockImplementationOnce(() => new Promise(() => {}));
      void service.judge(routed);
      await vi.waitFor(async () => expect(await held()).toBe(HELD_NANO));

      clock.now = INSTANT_EVAL_JUDGE_HOLD_TTL_MS - 1;
      expect(await held()).toBe(HELD_NANO);
      clock.now = INSTANT_EVAL_JUDGE_HOLD_TTL_MS;
      expect(await held()).toBe(0);
      const later = await service.judge(routed);

      expect(later).not.toHaveProperty("isRouteDropped");
    });
  });
});
