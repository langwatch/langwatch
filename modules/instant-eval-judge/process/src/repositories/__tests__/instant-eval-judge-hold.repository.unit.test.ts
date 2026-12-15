/**
 * The judge call hold store: the memory twin keeps the contract, and the Redis one asks for the
 * very keys and script the Instant Evals runs' holds use, so both modules share one store.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { createHash } from "node:crypto";

import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { InstantEvalJudgePostedTotalLostError } from "../instant-eval-judge-hold.repository.ts";
import { MemoryInstantEvalJudgeHoldRepository } from "../memory/memory.instant-eval-judge-hold.repository.ts";
import {
  INSTANT_EVAL_JUDGE_HOLD_POST_SCRIPT,
  INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT,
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

  /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
  it("refuses a checked hold read before a lost total, and counts from a reading after it", async () => {
    const store = memoryOn();
    const base = { organizationId: ORG, holdId: "a", nanoUsd: 10, limitNanoUsd: 60, ttlMs: MINUTE };
    const before = await store.getPosted({ organizationId: ORG });
    await store.post({ organizationId: ORG, nanoUsd: 30 });

    store.losePosted({ organizationId: ORG });
    await store.post({ organizationId: ORG, nanoUsd: 40 });

    await expect(store.reserve({ ...base, postedSince: before })).rejects.toBeInstanceOf(
      InstantEvalJudgePostedTotalLostError,
    );
    const after = await store.getPosted({ organizationId: ORG });
    await store.post({ organizationId: ORG, nanoUsd: 45 });
    expect((await store.reserve({ ...base, postedSince: after })).isReserved).toBe(true);
    expect((await store.reserve({ ...base, nanoUsd: 20, postedSince: after })).isReserved).toBe(
      false,
    );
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
    const mintEpoch = () => "epoch_1";
    return { evals, repository: RedisInstantEvalJudgeHoldRepository.create({ redis, mintEpoch }) };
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
    expect(evals[0]!.keyCount).toBe(2);
    expect(evals[0]!.args[0]).toBe("langwatch:{instant-evals:free-budget:org_1}:reservations");
    expect(evals[0]!.args[1]).toBe("langwatch:{instant-evals:free-budget:org_1}:posted");
    expect(evals[0]!.args[2]).toBe("langwatch:{instant-evals:free-budget:org_1}:reservation:");
    // No posted total given: an unchecked hold counts nothing posted since.
    expect(evals[0]!.args.slice(3)).toEqual(["single:a", "40", "60", "90", "", "0", ""]);
  });

  /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
  it("checks a hold against the posted total and epoch admission read", async () => {
    const { repository, evals } = redisAnswering([1, "40"]);
    const postedSince = { nanoUsd: 12.4, epoch: "epoch_1" };

    await repository.reserve({
      organizationId: ORG,
      holdId: "single:a",
      nanoUsd: 40,
      limitNanoUsd: 60,
      ttlMs: 90_000,
      postedSince,
    });

    expect(evals[0]!.args.slice(7)).toEqual(["12", "0", "epoch_1"]);
  });

  /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
  it("throws when the script answers that the posted total was lost", async () => {
    const { repository } = redisAnswering([-1, "0"]);

    await expect(
      repository.reserve({
        organizationId: ORG,
        holdId: "single:a",
        nanoUsd: 40,
        limitNanoUsd: 60,
        ttlMs: 90_000,
        postedSince: { nanoUsd: 0, epoch: "epoch_1" },
      }),
    ).rejects.toBeInstanceOf(InstantEvalJudgePostedTotalLostError);
  });

  /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
  it("reads the posted total under its epoch, minting one where the store holds none", async () => {
    const { repository, evals } = redisAnswering(["epoch_0", "250"]);

    const posted = await repository.getPosted({ organizationId: ORG });

    expect(posted).toEqual({ nanoUsd: 250, epoch: "epoch_0" });
    expect(evals[0]!.script).toBe(INSTANT_EVAL_JUDGE_HOLD_POSTED_SCRIPT);
    expect(evals[0]!.args).toEqual([
      "langwatch:{instant-evals:free-budget:org_1}:posted",
      "epoch_1",
    ]);
  });

  /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
  it("admits nothing on a posted total read with no epoch", async () => {
    const { repository } = redisAnswering(null);

    await expect(repository.getPosted({ organizationId: ORG })).rejects.toThrow(
      "the Instant Evals hold store answered no posted total",
    );
  });

  /** @scenario "A spend row that lands while a call is out counts in the call's next send" */
  it("posts a landed row and drops its hold in one script, in the organization's slot", async () => {
    const { repository, evals } = redisAnswering(1);

    await repository.post({ organizationId: ORG, nanoUsd: 12.6, holdId: "run_a" });

    expect(evals[0]!.script).toBe(INSTANT_EVAL_JUDGE_HOLD_POST_SCRIPT);
    expect(evals[0]!.keyCount).toBe(2);
    expect(evals[0]!.args.slice(0, 5)).toEqual([
      "langwatch:{instant-evals:free-budget:org_1}:reservations",
      "langwatch:{instant-evals:free-budget:org_1}:posted",
      "langwatch:{instant-evals:free-budget:org_1}:reservation:",
      "run_a",
      "13",
    ]);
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
   * The runs' script but for the index lifetime, which only grows, and the posted total a checked
   * hold counts. Editing it must be a decision: this pin and the runs' script change together.
   */
  it("keeps the reserve script as reviewed, with an index lifetime that never shrinks", () => {
    expect(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).toContain(
      "if redis.call('PTTL', index) < ttl * 1000 then",
    );
    expect(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).not.toMatch(/^redis\.call\('P?EXPIRE', index/m);
    const hash = createHash("sha256").update(INSTANT_EVAL_JUDGE_HOLD_RESERVE_SCRIPT).digest("hex");

    expect(hash).toBe("d28bb88cbdc08f4f71499c6f92af6f5bfe9dbebdc45489bb775c85507b6fb93a");
  });
});
