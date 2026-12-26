/**
 * @vitest-environment node
 * @see modules/evaluation/specs/monitor-error-rate.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisMonitorErrorRateRepository } from "../redis.monitor-error-rate.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const KEY = {
  projectId: `project-${Date.now()}`,
  monitorId: "monitor-1",
  monitorRevision: 1_792_922_400_000,
};
const NOW = 1_792_922_700_000;

describe.skipIf(!redisUrl)("the monitor error-rate counts over Redis", () => {
  let redis: RedisConnection;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    const base = `evaluation:monitor_error_rate:{${KEY.projectId}:${KEY.monitorId}:${KEY.monitorRevision}}`;
    const messageKeys = await redis?.keys(`${base}:messages:*`);
    await redis?.del(`${base}:counts`, `${base}:reported`, ...(messageKeys ?? []));
    await redis?.quit();
  });

  describe("when two workers each record half of a revision's runs", () => {
    /** @scenario "The window counts are shared through Redis" */
    it("reads the same counts from both and lets one claim the report", async () => {
      const workerA = RedisMonitorErrorRateRepository.create({ redis });
      const workerB = RedisMonitorErrorRateRepository.create({ redis });

      for (let index = 0; index < 25; index++) {
        await workerA.record({
          ...KEY,
          outcome: "error",
          errorMessage: "Evaluator timed out",
          now: NOW,
        });
        await workerB.record({
          ...KEY,
          outcome: index < 20 ? "error" : "processed",
          ...(index < 20
            ? { errorMessage: index < 2 ? "Rate limited" : "Evaluator timed out" }
            : {}),
          now: NOW + 60_000,
        });
      }
      const counts = await workerA.record({ ...KEY, outcome: "processed", now: NOW + 120_000 });

      expect(counts).toEqual({ runs: 51, errors: 45, setupErrors: 0 });
      expect(await workerB.findTopErrors({ ...KEY, now: NOW + 120_000 })).toEqual([
        { message: "Evaluator timed out", cause: null },
        { message: "Rate limited", cause: null },
      ]);
      expect(await workerA.claimReport(KEY)).toBe(true);
      expect(await workerB.claimReport(KEY)).toBe(false);

      await workerB.releaseReport(KEY);
      expect(await workerB.claimReport(KEY)).toBe(true);
    });
  });

  describe("when the errors were counted with their causes", () => {
    /** @scenario "The most common error is reported with its cause" */
    it("reads each message with its newest cause, and none for one counted without", async () => {
      const repository = RedisMonitorErrorRateRepository.create({ redis });
      const key = { ...KEY, monitorId: "monitor-causes" };
      const refused = { ...key, outcome: "error" as const, errorMessage: "Key refused" };
      const later = NOW + 10 * 60_000;
      await repository.record({ ...refused, now: NOW });
      await repository.record({
        ...refused,
        errorCause: "evaluator_credential_invalid",
        now: later,
      });
      await repository.record({
        ...key,
        outcome: "error",
        errorMessage: "Counted by an older release",
        now: later,
      });

      expect(await repository.findTopErrors({ ...key, now: later })).toEqual([
        { message: "Key refused", cause: "evaluator_credential_invalid" },
        { message: "Counted by an older release", cause: null },
      ]);
      const keys = await redis.keys(
        `evaluation:monitor_error_rate:{${key.projectId}:${key.monitorId}:*`,
      );
      for (const name of keys) expect(await redis.ttl(name)).toBeGreaterThan(0);
      await redis.del(...keys);
    });
  });

  describe("when a bucket is older than the hour", () => {
    it("leaves it out of the counts and of the top errors", async () => {
      const repository = RedisMonitorErrorRateRepository.create({ redis });
      const later = NOW + 2 * 60 * 60 * 1000;

      expect(
        await repository.record({
          ...KEY,
          outcome: "error",
          errorMessage: "Bad gateway",
          isSetupError: true,
          now: later,
        }),
      ).toEqual({ runs: 1, errors: 1, setupErrors: 1 });
      expect(await repository.findTopErrors({ ...KEY, now: later })).toEqual([
        { message: "Bad gateway", cause: null },
      ]);
    });
  });

  describe("when a judge reads the hour's runs of a revision two workers recorded", () => {
    /** @scenario The match rate a judge reads is the hour's settled runs, read without counting one */
    it("reads the window's total from either worker and records nothing", async () => {
      const workerA = RedisMonitorErrorRateRepository.create({ redis });
      const workerB = RedisMonitorErrorRateRepository.create({ redis });
      const key = { ...KEY, monitorId: "monitor-rate" };
      await workerA.record({ ...key, outcome: "processed", now: NOW });
      await workerB.record({ ...key, outcome: "error", now: NOW + 60_000 });
      await workerB.record({ ...key, outcome: "processed", now: NOW + 120_000 });

      expect(await workerA.countRuns({ ...key, now: NOW + 120_000 })).toBe(3);
      expect(await workerB.countRuns({ ...key, now: NOW + 120_000 })).toBe(3);
      expect(await workerA.countRuns({ ...key, now: NOW + 2 * 60 * 60 * 1000 })).toBe(0);

      const base = `evaluation:monitor_error_rate:{${key.projectId}:${key.monitorId}:${key.monitorRevision}}`;
      await redis.del(`${base}:counts`);
    });
  });

  describe("when a revision keeps receiving runs for hours", () => {
    it("drops the buckets that left the window, so the hash stays bounded", async () => {
      const repository = RedisMonitorErrorRateRepository.create({ redis });
      const key = { ...KEY, monitorId: "monitor-busy" };
      const fiveMinutes = 5 * 60 * 1000;
      for (let step = 0; step < 6 * 12; step++) {
        await repository.record({ ...key, outcome: "error", now: NOW + step * fiveMinutes });
      }

      const base = `evaluation:monitor_error_rate:{${key.projectId}:${key.monitorId}:${key.monitorRevision}}`;
      expect(await redis.hlen(`${base}:counts`)).toBeLessThanOrEqual(2 * 12);
      await redis.del(`${base}:counts`);
    });
  });

  describe("when two workers send the same stable block", () => {
    /** @scenario Trace system instructions that change on every trace get no cache marker */
    it("reads a block one worker recorded from the other, and keeps the digest for an hour", async () => {
      const workerA = RedisMonitorErrorRateRepository.create({ redis });
      const workerB = RedisMonitorErrorRateRepository.create({ redis });
      const block = { projectId: KEY.projectId, monitorId: "monitor-stable", digest: "d1" };

      const before = await workerB.hasStableBlock({ ...block, withinMs: 60 * 60 * 1000, now: NOW });
      await workerA.recordStableBlock({ ...block, now: NOW });
      const after = await workerB.hasStableBlock({
        ...block,
        withinMs: 60 * 60 * 1000,
        now: NOW + 60_000,
      });
      const other = await workerB.hasStableBlock({
        ...block,
        digest: "d2",
        withinMs: 60 * 60 * 1000,
        now: NOW,
      });

      expect({ before, after, other }).toEqual({ before: false, after: true, other: false });
      const key = `evaluation:monitor_error_rate:{${block.projectId}:${block.monitorId}}:stable:d1`;
      const ttl = await redis.pttl(key);
      expect(ttl).toBeGreaterThan(59 * 60 * 1000);
      expect(ttl).toBeLessThanOrEqual(60 * 60 * 1000);
      await redis.del(key);
    });

    /** @scenario Trace system instructions that change on every trace get no cache marker */
    it("does not count a block whose send time is an hour old, even when a late write kept the key", async () => {
      const repository = RedisMonitorErrorRateRepository.create({ redis });
      const block = { projectId: KEY.projectId, monitorId: "monitor-stable-late", digest: "d1" };

      await repository.recordStableBlock({ ...block, now: NOW });
      const late = await repository.hasStableBlock({
        ...block,
        withinMs: 60 * 60 * 1000,
        now: NOW + 61 * 60 * 1000,
      });

      expect(late).toBe(false);
      await redis.del(
        `evaluation:monitor_error_rate:{${block.projectId}:${block.monitorId}}:stable:d1`,
      );
    });

    /** @scenario Trace system instructions that change on every trace get no cache marker */
    it("keeps the newer send time when an older write lands after it", async () => {
      const workerA = RedisMonitorErrorRateRepository.create({ redis });
      const workerB = RedisMonitorErrorRateRepository.create({ redis });
      const block = { projectId: KEY.projectId, monitorId: "monitor-stable-race", digest: "d1" };

      await workerB.recordStableBlock({ ...block, now: NOW + 65 * 60 * 1000 });
      await workerA.recordStableBlock({ ...block, now: NOW });
      const sent = await workerB.hasStableBlock({
        ...block,
        withinMs: 60 * 60 * 1000,
        now: NOW + 67 * 60 * 1000,
      });

      expect(sent).toBe(true);
      await redis.del(
        `evaluation:monitor_error_rate:{${block.projectId}:${block.monitorId}}:stable:d1`,
      );
    });
  });
});
