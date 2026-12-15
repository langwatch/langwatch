/**
 * One judge call's hold on a free organization's dollar: each send adds its worst case, gives back
 * what it did not cost, and the call ends settled to its charge or released.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  InstantEvalJudgeHoldRepository,
  InstantEvalJudgePosted,
} from "../../repositories/instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../../repositories/memory/memory.instant-eval-judge-hold.repository.ts";
import { RedisInstantEvalJudgeHoldRepository } from "../../repositories/redis/redis.instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_RENEW_MS,
  INSTANT_EVAL_JUDGE_HOLD_STORE_WAIT_MS,
  INSTANT_EVAL_JUDGE_HOLD_TTL_MS,
} from "../../rules/instant-eval-judge-hold.rules.ts";
import { InstantEvalJudgeCallHoldService } from "../instant-eval-judge-call-hold.service.ts";

const ORGANIZATION_ID = "organization-1";
const ONE_DOLLAR = 1_000_000_000n;
/** No markup, so a cost of ours is held at itself and the numbers read plainly. */
const PRICING = { usdPerMillionInputTokens: 1, markup: 1 };

function callHold({
  holds,
  roomNanoUsd,
  posted,
  logger = createTestLogger().logger,
}: {
  holds: InstantEvalJudgeHoldRepository;
  roomNanoUsd: bigint;
  /** The posted total read at admission; absent counts no row landing later. */
  posted?: InstantEvalJudgePosted;
  logger?: ReturnType<typeof createTestLogger>["logger"];
}) {
  return InstantEvalJudgeCallHoldService.create({
    holds,
    organizationId: ORGANIZATION_ID,
    spentNanoUsd: ONE_DOLLAR - roomNanoUsd,
    posted,
    pricing: PRICING,
    logger,
  });
}

/** The memory store, whose checked reserves wait until `answer` once they have reached it. */
function storeAnsweringLate() {
  const memory = MemoryInstantEvalJudgeHoldRepository.create();
  let answer: () => void = () => undefined;
  let reached: () => void = () => undefined;
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const isReached = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const holds: InstantEvalJudgeHoldRepository = {
    reserve: async (input) => {
      if (input.postedSince !== undefined) {
        reached();
        await late;
      }
      return memory.reserve(input);
    },
    release: (input) => memory.release(input),
    getPosted: (input) => memory.getPosted(input),
    post: (input) => memory.post(input),
  };
  return { memory, holds, answer: () => answer(), isReached };
}

describe("given a call with room for 100 units", () => {
  describe("when a send held 80 and failed without cost", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("gives the 80 back at once, so a 40 fallback fits", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      expect(await hold.hold(80)).toBe(true);
      hold.settle({ heldNanoUsd: 80, costNanoUsd: 0 });

      expect(await hold.hold(40)).toBe(true);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(40);
    });
  });

  describe("when two sends go out together", () => {
    /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
    it("holds the first and refuses the second when both do not fit", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      const held = await Promise.all([hold.hold(60), hold.hold(60)]);

      expect(held).toEqual([true, false]);
      expect(hold.isRefused).toBe(true);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(60);
    });
  });

  describe("when a send's worst case has no price", () => {
    /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
    it("refuses it and holds nothing", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });

      expect(await hold.hold(Number.POSITIVE_INFINITY)).toBe(false);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the call ends", () => {
    /** @scenario "A judge call that fails or bills nothing releases its hold" */
    it("settles to the charge, or releases when nothing was charged", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const charged = callHold({ holds, roomNanoUsd: 100n });
      const free = callHold({ holds, roomNanoUsd: 100n });
      await charged.hold(50);
      await free.hold(30);

      await charged.finish({ priceUsd: 20 / 1_000_000_000 });
      await free.finish({ priceUsd: 0 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(20);
    });
  });

  describe("when a charged call was billed past the room its hold had", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("holds the whole charge, already incurred, rather than what fitted", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);

      await hold.finish({ priceUsd: 200 / 1_000_000_000 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(200);
    });

    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("logs the charge past its hold at error, naming both", async () => {
      const { logger, lines } = createTestLogger();
      const hold = callHold({
        holds: MemoryInstantEvalJudgeHoldRepository.create(),
        roomNanoUsd: 100n,
        logger,
      });
      await hold.hold(50);

      await hold.finish({ priceUsd: 200 / 1_000_000_000 });

      const overage = lines.find((line) => line.level === 50);
      expect(overage).toMatchObject({ heldNanoUsd: 50, chargedNanoUsd: 200 });
    });

    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("logs nothing at error for a charge within its hold", async () => {
      const { logger, lines } = createTestLogger();
      const hold = callHold({
        holds: MemoryInstantEvalJudgeHoldRepository.create(),
        roomNanoUsd: 100n,
        logger,
      });
      await hold.hold(50);

      await hold.finish({ priceUsd: 50 / 1_000_000_000 });

      expect(lines.filter((line) => line.level >= 50)).toEqual([]);
    });
  });

  describe("when another call's spend row lands while this call is out", () => {
    /** @scenario "A spend row that lands while a call is out counts in the call's next send" */
    it("counts that charge, whose hold the row released, in the next send's room", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const base = { organizationId: ORGANIZATION_ID, limitNanoUsd: 100, ttlMs: 60_000 };
      await holds.reserve({ ...base, holdId: "single:other", nanoUsd: 50 });
      const posted = await holds.getPosted({ organizationId: ORGANIZATION_ID });
      const hold = callHold({ holds, roomNanoUsd: 100n, posted });
      expect(await hold.hold(40)).toBe(true);

      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 50, holdId: "single:other" });

      expect(await hold.hold(20)).toBe(false);
      expect(await hold.hold(10)).toBe(true);
    });
  });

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

  describe("when the call's settle reaches the store after its spend row released the hold", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("does not bring the hold back", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);
      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 20, holdId: hold.id });

      await hold.finish({ priceUsd: 20 / 1_000_000_000 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
    });
  });

  describe("when the call has finished and its spend row released the hold", () => {
    /** @scenario "A charged call's hold stands until its spend row counts the charge" */
    it("never puts the hold back, whatever a late leg settles", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);
      await hold.finish({ priceUsd: 20 / 1_000_000_000 });
      await holds.post({ organizationId: ORGANIZATION_ID, nanoUsd: 20, holdId: hold.id });

      hold.settle({ heldNanoUsd: 50, costNanoUsd: 10 });
      await hold.finish({ priceUsd: 20 / 1_000_000_000 });

      expect(await hold.hold(10)).toBe(false);
      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(0);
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
