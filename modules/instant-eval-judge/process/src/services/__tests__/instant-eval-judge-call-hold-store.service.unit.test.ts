/**
 * One judge call's hold against its store: a store that is late, silent or lost its posted total,
 * a caller that stops mid-hold, and a call that outlives its hold's lifetime.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  callHold,
  ORGANIZATION_ID,
  storeAnsweringLate,
} from "../../__tests__/support/instant-eval-judge-call-hold.test-fakes.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import { RedisInstantEvalJudgeHoldRepository } from "../../repositories/redis/redis.instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_RENEW_MS,
  INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS,
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
} from "../../rules/instant-eval-judge-hold.rules.ts";
import type { InstantEvalJudgeCallHoldService } from "../instant-eval-judge-call-hold.service.ts";

describe("given a call with room for 100 units and a store it waits on", () => {
  describe("when the store lost the posted total the call was admitted against", () => {
    /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
    it("sends nothing and fails the call as not answered, never as a spent budget", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const posted = await holds.getPosted({ organizationId: ORGANIZATION_ID });
      const hold = callHold({ holds, roomNanoUsd: 100n, posted });
      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 50 });
      holds.losePosted({ organizationId: ORGANIZATION_ID });

      expect(await hold.hold(60)).toBe(false);

      expect(hold.isUnavailable).toBe(true);
      expect(() => hold.refusal({ spentNanoUsd: 0n })).toThrow(
        "Instant Evals could not hold the free budget",
      );
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the call finishes while a send's hold is still waiting on the store", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("does not send it, keeps no renewal going and leaves nothing held", async () => {
      vi.useFakeTimers();
      try {
        const { memory, holds, answer, isReached } = storeAnsweringLate();
        const posted = await memory.getPosted({ organizationId: ORGANIZATION_ID });
        const hold = callHold({ holds, roomNanoUsd: 100n, posted });

        const held = hold.hold(40);
        await isReached;
        const finished = hold.finish({ priceUsd: 0 });
        answer();
        await finished;

        expect(await held).toBe(false);
        await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_RENEW_MS * 2);
        expect(await memory.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when the caller stops while the store answers a send's hold", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("rejects with the stop and gives the hold back", async () => {
      const { memory, holds, answer, isReached } = storeAnsweringLate();
      const posted = await memory.getPosted({ organizationId: ORGANIZATION_ID });
      const hold = callHold({ holds, roomNanoUsd: 100n, posted });
      const stop = new AbortController();

      const held = hold.hold(40, stop.signal);
      await isReached;
      stop.abort(new Error("the caller left"));
      answer();

      await expect(held).rejects.toBe(stop.signal.reason);
      // Queued behind the give-back, so the store has seen it by then.
      expect(await hold.hold(100)).toBe(true);
      expect(await memory.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(100);
    });

    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("gives a caller's own ceiling its hold back too", async () => {
      const { memory, holds, answer, isReached } = storeAnsweringLate();
      const posted = await memory.getPosted({ organizationId: ORGANIZATION_ID });
      const hold = callHold({ holds, roomNanoUsd: 100n, posted });
      let callerHeld = 0;
      const ceiling = hold.besides({
        hold: async (nanoUsd) => {
          callerHeld += nanoUsd;
          return true;
        },
        settle: ({ heldNanoUsd, costNanoUsd }) => {
          callerHeld -= heldNanoUsd - costNanoUsd;
        },
      });
      const stop = new AbortController();

      const held = ceiling.hold(40, stop.signal);
      await isReached;
      stop.abort(new Error("the caller left"));
      answer();

      await expect(held).rejects.toBe(stop.signal.reason);
      expect(callerHeld).toBe(0);
    });

    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("rejects a send already stopped without asking the store", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const reserve = vi.spyOn(holds, "reserve");
      const hold = callHold({ holds, roomNanoUsd: 100n });
      const stop = new AbortController();
      stop.abort(new Error("the caller left"));

      await expect(hold.hold(40, stop.signal)).rejects.toBe(stop.signal.reason);
      expect(reserve).not.toHaveBeenCalled();
    });
  });
});

describe("given a hold store that does not answer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A hold store that cannot be reached refuses a free organization's call" */
  it("sends nothing once the wait is over, and finishing never waits forever", async () => {
    vi.useFakeTimers();
    const silent = RedisInstantEvalJudgeHoldRepository.create({
      redis: { eval: () => new Promise(() => undefined) },
    });
    const hold = callHold({ holds: silent, roomNanoUsd: 100n });

    const held = hold.hold(10);
    await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS);

    expect(await held).toBe(false);
    expect(hold.isUnavailable).toBe(true);
    // A second send of the same call is not waited on again.
    expect(await hold.hold(10)).toBe(false);
    const finished = hold.finish({ priceUsd: 0 });
    await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS);
    await expect(finished).resolves.toBeUndefined();
  });

  /** @scenario "A hold store that cannot be reached refuses a free organization's call" */
  it("refuses sends queued together within one wait, asking the store once", async () => {
    vi.useFakeTimers();
    let asked = 0;
    const silent = RedisInstantEvalJudgeHoldRepository.create({
      redis: {
        eval: () => {
          asked += 1;
          return new Promise(() => undefined);
        },
      },
    });
    const hold = callHold({ holds: silent, roomNanoUsd: 100n });
    const answers: boolean[] = [];

    const sends = [hold.hold(10), hold.hold(10)].map((send) =>
      send.then((isHeld) => answers.push(isHeld)),
    );
    await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS);

    expect(answers).toEqual([false, false]);
    expect(asked).toBe(1);
    await Promise.all(sends);
  });
});

describe("given a call still out past its hold's lifetime", () => {
  let holds: MemoryInstantEvalJudgeHoldRepository;
  let hold: InstantEvalJudgeCallHoldService;

  beforeEach(async () => {
    vi.useFakeTimers();
    holds = MemoryInstantEvalJudgeHoldRepository.create({
      now: () => Temporal.Instant.fromEpochMilliseconds(Date.now()),
    });
    hold = callHold({ holds, roomNanoUsd: 100n });
    await hold.hold(10);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "A judge call still out keeps its hold alive" */
  it("renews the hold so it is still there, and lets it go once finished", async () => {
    await vi.advanceTimersByTimeAsync(
      INSTANT_EVAL_JUDGE_HOLD_TTL_MS + INSTANT_EVAL_JUDGE_HOLD_RENEW_MS,
    );
    const heldWhileOut = await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID });
    await hold.finish({ priceUsd: 0 });
    // It stops renewing once the call ends: a later renewal would put the hold back.
    await vi.advanceTimersByTimeAsync(INSTANT_EVAL_JUDGE_HOLD_RENEW_MS * 2);

    expect(heldWhileOut).toBe(10);
    expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
  });

  /** @scenario "A judge call still out keeps its hold alive" */
  it("renews without checking the room, so another call's grown hold never lapses it", async () => {
    // Another call, admitted earlier with more room, now holds past this call's limit.
    await holds.reserve({
      organizationId: ORGANIZATION_ID,
      holdId: "other",
      nanoUsd: 500,
      limitNanoUsd: 1_000,
      ttlMs: INSTANT_EVAL_JUDGE_HOLD_TTL_MS * 4,
    });

    await vi.advanceTimersByTimeAsync(
      INSTANT_EVAL_JUDGE_HOLD_TTL_MS + INSTANT_EVAL_JUDGE_HOLD_RENEW_MS,
    );

    expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(510);
    await hold.finish({ priceUsd: 0 });
  });
});
