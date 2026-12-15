/**
 * One judge call's hold on a free organization's dollar: each send adds its worst case, gives back
 * what it did not cost, and the call ends settled to its charge or released.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InstantEvalJudgeHoldRepository } from "../../repositories/instant-eval-judge-hold.repository.ts";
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
}: {
  holds: InstantEvalJudgeHoldRepository;
  roomNanoUsd: bigint;
}) {
  return InstantEvalJudgeCallHoldService.create({
    holds,
    organizationId: ORGANIZATION_ID,
    spentNanoUsd: ONE_DOLLAR - roomNanoUsd,
    pricing: PRICING,
    logger: createTestLogger().logger,
  });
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

  describe("when a charged call's settled hold cannot replace its hold", () => {
    /** @scenario "A charged call keeps its hold when the charge cannot replace it" */
    it("keeps the hold it had rather than dropping it", async () => {
      const holds = MemoryInstantEvalJudgeHoldRepository.create();
      const hold = callHold({ holds, roomNanoUsd: 100n });
      await hold.hold(50);

      // Billed past its room: 200 units cannot stand where 100 fit.
      await hold.finish({ priceUsd: 200 / 1_000_000_000 });

      expect(await holds.heldNanoUsd({ organizationId: ORGANIZATION_ID })).toBe(50);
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
