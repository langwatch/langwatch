/**
 * The judge call hold store: the memory twin keeps the contract, and the Redis one asks for the
 * very keys and script the Instant Evals runs' holds use, so both modules share one store.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createHash } from "node:crypto";

import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryInstantEvalJudgeHoldRepository } from "../memory/memory.instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_RELEASE_SCRIPT,
  INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT,
  type InstantEvalJudgeHoldRedis,
  RedisInstantEvalJudgeHoldRepository,
} from "../redis/redis.instant-eval-judge-hold.repository.ts";

const ORG = "org_1";
const MINUTE = 60_000;

function memoryOn(clock: { now: number } = { now: 0 }) {
  return MemoryInstantEvalJudgeHoldRepository.create({
    now: () => Temporal.Instant.fromEpochMilliseconds(clock.now),
  });
}

describe("given the memory hold store with sixty units of room", () => {
  /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
  it("holds the first and refuses the second, answering both atomically", async () => {
    const store = memoryOn();
    const reserve = (holdId: string) =>
      store.reserve({ organizationId: ORG, holdId, nanoUsd: 40, limitNanoUsd: 60, ttlMs: MINUTE });

    const [first, second] = await Promise.all([reserve("a"), reserve("b")]);

    expect([first.isReserved, second.isReserved]).toEqual([true, false]);
    expect(await store.heldNanoUsd({ organizationId: ORG })).toBe(40);
  });

  /** @scenario "A free organization's judge call holds its worst case before anything is sent" */
  it("replaces a hold under the same id instead of adding to it", async () => {
    const store = memoryOn();
    const base = { organizationId: ORG, holdId: "a", limitNanoUsd: 60, ttlMs: MINUTE };
    await store.reserve({ ...base, nanoUsd: 40 });

    const settled = await store.reserve({ ...base, nanoUsd: 5 });

    expect(settled.isReserved).toBe(true);
    expect(await store.heldNanoUsd({ organizationId: ORG })).toBe(5);
  });

  /** @scenario "A judge call's hold lapses when its process dies" */
  it("drops a hold once its lifetime has passed, and a release of a lapsed one is no error", async () => {
    const clock = { now: 0 };
    const store = memoryOn(clock);
    await store.reserve({
      organizationId: ORG,
      holdId: "a",
      nanoUsd: 40,
      limitNanoUsd: 60,
      ttlMs: MINUTE,
    });

    clock.now = MINUTE;

    expect(await store.heldNanoUsd({ organizationId: ORG })).toBe(0);
    await expect(store.release({ organizationId: ORG, holdId: "a" })).resolves.toBeUndefined();
  });

  it("keeps organizations apart", async () => {
    const store = memoryOn();
    const reserve = (organizationId: string) =>
      store.reserve({ organizationId, holdId: "a", nanoUsd: 40, limitNanoUsd: 60, ttlMs: MINUTE });

    expect((await reserve("org_1")).isReserved).toBe(true);
    expect((await reserve("org_2")).isReserved).toBe(true);
  });
});

describe("given the Redis hold store", () => {
  function redisAnswering(reply: unknown) {
    const evals: { script: string; keyCount: number; args: string[] }[] = [];
    const redis: InstantEvalJudgeHoldRedis = {
      eval: async (script, keyCount, ...args) => {
        evals.push({ script, keyCount, args });
        return reply;
      },
    };
    return { evals, repository: RedisInstantEvalJudgeHoldRepository.create({ redis }) };
  }

  /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
  it("asks for the keys the runs' holds use, in one hash slot, with the lifetime in seconds", async () => {
    const { repository, evals } = redisAnswering([1, "40"]);

    const outcome = await repository.reserve({
      organizationId: ORG,
      holdId: "single:a",
      nanoUsd: 40.4,
      limitNanoUsd: 60,
      ttlMs: 90_000,
    });

    // The script answers 40 in total, all of it this hold: nothing else is held beside it.
    expect(outcome).toEqual({ isReserved: true, heldNanoUsd: 0 });
    expect(evals[0]!.script).toBe(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT);
    expect(evals[0]!.keyCount).toBe(1);
    expect(evals[0]!.args[0]).toBe("langwatch:{instant-evals:free-budget:org_1}:reservations");
    expect(evals[0]!.args[1]).toBe("langwatch:{instant-evals:free-budget:org_1}:reservation:");
    expect(evals[0]!.args.slice(2)).toEqual(["single:a", "40", "60", "90"]);
  });

  /** @scenario "A burst of judge calls never takes a free organization past one dollar" */
  it("reports a refusal when the script answers that the hold did not fit", async () => {
    const { repository } = redisAnswering([0, "55"]);

    await expect(
      repository.reserve({
        organizationId: ORG,
        holdId: "single:b",
        nanoUsd: 40,
        limitNanoUsd: 60,
        ttlMs: 90_000,
      }),
    ).resolves.toEqual({ isReserved: false, heldNanoUsd: 55 });
  });

  it("reads an unreadable reply as a refusal, never as a hold", async () => {
    const { repository } = redisAnswering("garbage");

    const outcome = await repository.reserve({
      organizationId: ORG,
      holdId: "single:c",
      nanoUsd: 1,
      limitNanoUsd: 60,
      ttlMs: 1000,
    });

    expect(outcome.isReserved).toBe(false);
  });

  /** @scenario "A judge call that fails or bills nothing releases its hold" */
  it("releases by dropping the hold key and its index member in one script", async () => {
    const { repository, evals } = redisAnswering(1);

    await repository.release({ organizationId: ORG, holdId: "single:a" });

    expect(evals[0]!.script).toBe(INSTANT_EVAL_JUDGE_HOLD_RELEASE_SCRIPT);
    expect(evals[0]!.args).toEqual([
      "langwatch:{instant-evals:free-budget:org_1}:reservations",
      "langwatch:{instant-evals:free-budget:org_1}:reservation:",
      "single:a",
    ]);
  });

  /**
   * The script is the runs' one but for the index lifetime, which only grows. Editing it must be
   * a decision: this pin, and the runs' script beside it in modules/instant-eval, change together.
   */
  it("keeps the reserve script as reviewed, with an index lifetime that never shrinks", () => {
    expect(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).toContain(
      "if redis.call('PTTL', index) < ttl * 1000 then",
    );
    expect(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).not.toMatch(/^redis\.call\('P?EXPIRE', index/m);
    const hash = createHash("sha256").update(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).digest("hex");

    expect(hash).toBe("fbd28638f76ff5c9621e16c964536f563df5d6341dc4a08ae3c9593c085302b3");
  });
});
