/**
 * @vitest-environment node
 * The intake's per-caller counters in Redis, over a stand-in connection.
 * @see modules/ops/specs/bug-report-intake-limit.feature
 */
import { describe, expect, it } from "vitest";

import {
  type CounterConnection,
  RedisBugReportRateLimitRepository,
} from "../redis/redis.bug-report-rate-limit.repository.ts";

const window = { key: "bug-report:203.0.113.7", windowSeconds: 3600, max: 2 };
const redisKey = "langwatch:ratelimit:bug-report:203.0.113.7";

/** Redis's counter commands over two maps: the counts, and the expiries asked for. */
function counterConnection(): {
  counts: Map<string, number>;
  expiries: Map<string, number>;
  connection: CounterConnection;
} {
  const counts = new Map<string, number>();
  const expiries = new Map<string, number>();
  const sets = new Map<string, Set<string>>();
  const connection: CounterConnection = {
    sadd: (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>();
      const added = set.has(member) ? 0 : 1;
      set.add(member);
      sets.set(key, set);
      counts.set(key, set.size);
      return Promise.resolve(added);
    },
    scard: (key: string) => Promise.resolve(sets.get(key)?.size ?? 0),
    incr: (key: string) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return Promise.resolve(next);
    },
    ttl: (key: string) => Promise.resolve(expiries.get(key) ?? (counts.has(key) ? -1 : -2)),
    expire: (key: string, seconds: number) => {
      expiries.set(key, seconds);
      return Promise.resolve(1);
    },
  };
  return { counts, expiries, connection };
}

function unreachable(): Promise<number> {
  return Promise.reject(new Error("connection refused"));
}

describe("given the Redis bug report rate limit repository", () => {
  describe("when a caller spends past the allowance", () => {
    it("refuses the call past it and opens the window once", async () => {
      const { expiries, connection } = counterConnection();
      const limits = RedisBugReportRateLimitRepository.create({ connection });

      const answers = [];
      for (let sent = 0; sent < 3; sent++) answers.push((await limits.consume(window)).allowed);

      expect(answers).toEqual([true, true, false]);
      expect(expiries.get(redisKey)).toBe(3600);
    });
  });

  describe("when the shared-only count is spent past its max", () => {
    it("grows the count, refuses past max and opens the window", async () => {
      const { expiries, connection } = counterConnection();
      const limits = RedisBugReportRateLimitRepository.create({ connection });

      const answers = [];
      for (let sent = 0; sent < 3; sent++) answers.push(await limits.consumeShared(window));

      expect(answers).toEqual([
        { allowed: true, count: 1 },
        { allowed: true, count: 2 },
        { allowed: false, count: 3 },
      ]);
      expect(expiries.get(redisKey)).toBe(3600);
    });
  });

  describe("when a caller's shared count has no expiry", () => {
    /** @scenario "A shared count left without a window is given one" */
    it("sets the window on the next call", async () => {
      const { counts, expiries, connection } = counterConnection();
      counts.set(redisKey, 5);
      const limits = RedisBugReportRateLimitRepository.create({ connection });

      await limits.consume(window);

      expect(expiries.get(redisKey)).toBe(3600);
    });
  });

  describe("when Redis cannot be reached", () => {
    /** @scenario "The allowance holds in this process when the shared count is unreachable" */
    it("counts in this process and refuses the excess", async () => {
      const limits = RedisBugReportRateLimitRepository.create({
        connection: {
          incr: unreachable,
          ttl: unreachable,
          expire: unreachable,
          sadd: unreachable,
          scard: unreachable,
        },
      });

      const answers = [];
      for (let sent = 0; sent < 3; sent++) answers.push((await limits.consume(window)).allowed);

      expect(answers).toEqual([true, true, false]);
    });

    it("rejects a shared-only count instead of counting in this process", async () => {
      const limits = RedisBugReportRateLimitRepository.create({
        connection: {
          incr: unreachable,
          ttl: unreachable,
          expire: unreachable,
          sadd: unreachable,
          scard: unreachable,
        },
      });

      await expect(limits.consumeShared(window)).rejects.toThrow(/connection refused/);
    });
  });

  describe("when the shared count is raised but its expiry cannot be set", () => {
    /** @scenario "The alert cap keeps the shared count when only its window cannot be set" */
    it("answers with the count Redis returned", async () => {
      const { counts, connection } = counterConnection();
      counts.set(redisKey, 2);
      const limits = RedisBugReportRateLimitRepository.create({
        connection: { ...connection, ttl: unreachable, expire: unreachable },
      });

      await expect(limits.consumeShared(window)).resolves.toEqual({ allowed: false, count: 3 });
    });
  });

  describe("when callers are counted per shape", () => {
    it("answers how many distinct callers sent it and opens the window once", async () => {
      const { expiries, connection } = counterConnection();
      const limits = RedisBugReportRateLimitRepository.create({ connection });
      const shape = { key: "bug-report-shape:title:abc", windowSeconds: 3600 };

      await limits.countDistinct({ ...shape, member: "caller-a" });
      await limits.countDistinct({ ...shape, member: "caller-a" });
      const third = await limits.countDistinct({ ...shape, member: "caller-b" });

      expect(third).toEqual({ distinct: 2 });
      expect(expiries.get("langwatch:distinct:bug-report-shape:title:abc")).toBe(3600);
    });

    it("counts in this process when Redis cannot be reached", async () => {
      const limits = RedisBugReportRateLimitRepository.create({
        connection: {
          incr: unreachable,
          ttl: unreachable,
          expire: unreachable,
          sadd: unreachable,
          scard: unreachable,
        },
      });
      const shape = { key: "bug-report-shape:title:abc", windowSeconds: 3600 };

      await limits.countDistinct({ ...shape, member: "caller-a" });
      const second = await limits.countDistinct({ ...shape, member: "caller-b" });

      expect(second).toEqual({ distinct: 2 });
    });
  });
});
