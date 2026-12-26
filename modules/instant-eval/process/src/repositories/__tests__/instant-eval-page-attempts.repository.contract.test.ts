/**
 * @vitest-environment node
 * A run's failed page attempts add up alike over the memory twin and the Redis hash.
 * Spec: modules/instant-eval/specs/instant-eval-pipeline.feature
 */
import { describe, expect, it } from "vitest";

import type { InstantEvalPageAttemptsRepository } from "../instant-eval-page-attempts.repository.ts";
import { MemoryInstantEvalPageAttemptsRepository } from "../memory/memory.instant-eval-page-attempts.repository.ts";
import {
  type InstantEvalPageAttemptsRedis,
  RedisInstantEvalPageAttemptsRepository,
} from "../redis/redis.instant-eval-page-attempts.repository.ts";

/** The Redis calls the repository makes, over a map, refusing a fraction as Redis does. */
function hashRedis(expiries: [string, number][] = []): InstantEvalPageAttemptsRedis {
  const hashes = new Map<string, Record<string, string>>();
  return {
    hincrby: async (key, field, increment) => {
      if (!Number.isInteger(increment)) throw new Error("ERR value is not an integer");
      const hash = hashes.get(key) ?? {};
      const total = Number(hash[field] ?? 0) + increment;
      hashes.set(key, { ...hash, [field]: String(total) });
      return total;
    },
    expire: async (key, seconds) => {
      expiries.push([key, seconds]);
      return 1;
    },
    hgetall: async (key) => hashes.get(key) ?? {},
  };
}

function contractCases(makeRepository: () => InstantEvalPageAttemptsRepository): void {
  it("reads a run whose pages never failed as none", async () => {
    await expect(makeRepository().findByRun({ runId: "run-1" })).resolves.toEqual([]);
  });

  /** @scenario "A run's failed page attempts are kept for every process that judges it" */
  it("adds up a page's attempts, rounded up, and keeps the pages and runs apart", async () => {
    const repository = makeRepository();

    await repository.add({ runId: "run-1", page: 0, usedNanoUsd: 10.2 });
    await repository.add({ runId: "run-1", page: 0, usedNanoUsd: 5 });
    await repository.add({ runId: "run-1", page: 3, usedNanoUsd: 7 });
    await repository.add({ runId: "run-2", page: 0, usedNanoUsd: 100 });

    await expect(repository.findByRun({ runId: "run-1" })).resolves.toEqual([
      { page: 0, usedNanoUsd: 16 },
      { page: 3, usedNanoUsd: 7 },
    ]);
  });
}

describe("given the instant-eval memory page attempts repository", () => {
  contractCases(() => MemoryInstantEvalPageAttemptsRepository.create());
});

describe("given the instant-eval Redis page attempts repository", () => {
  contractCases(() => RedisInstantEvalPageAttemptsRepository.create({ redis: hashRedis() }));

  /** @scenario "A run's failed page attempts are kept for every process that judges it" */
  it("lets the run's attempts expire a day after the last one was added", async () => {
    const expiries: [string, number][] = [];
    const repository = RedisInstantEvalPageAttemptsRepository.create({
      redis: hashRedis(expiries),
    });

    await repository.add({ runId: "run-1", page: 0, usedNanoUsd: 1 });

    expect(expiries).toEqual([["instant_eval:page_attempts:run-1", 86_400]]);
  });

  /** @scenario "A run's failed page attempts are kept for every process that judges it" */
  it("starts that day again on every read, so a long run keeps them", async () => {
    const expiries: [string, number][] = [];
    const repository = RedisInstantEvalPageAttemptsRepository.create({
      redis: hashRedis(expiries),
    });

    await repository.findByRun({ runId: "run-1" });
    expect(expiries).toEqual([]);
    await repository.add({ runId: "run-1", page: 0, usedNanoUsd: 1 });
    await repository.findByRun({ runId: "run-1" });

    expect(expiries).toHaveLength(2);
  });
});
