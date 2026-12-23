// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The sync's saved place over an in-memory Redis: it survives the round trip as text.
 * @see enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { RedisNurturingEmailVerifiedSyncRepository } from "../redis.nurturing-email-verified-sync.repository.ts";

describe("RedisNurturingEmailVerifiedSyncRepository", () => {
  describe("when a place was saved", () => {
    it.each([
      { after: { updatedAt: 1_000, userId: "user-1" }, passStartedAt: 500 },
      { passStartedAt: 500 },
    ])("reads %o back equal", async (progress) => {
      const repository = RedisNurturingEmailVerifiedSyncRepository.create({
        redis: memoryRedisDouble(),
      });

      await repository.saveProgress(progress);

      await expect(repository.getProgress()).resolves.toEqual(progress);
    });
  });

  describe("when a count of runs stopped for later was saved", () => {
    it("reads it back, and 0 before any was saved", async () => {
      const repository = RedisNurturingEmailVerifiedSyncRepository.create({
        redis: memoryRedisDouble(),
      });

      await expect(repository.getLaterRuns()).resolves.toBe(0);
      await repository.saveLaterRuns(3);

      await expect(repository.getLaterRuns()).resolves.toBe(3);
    });
  });

  describe("when the value is missing or cannot be read", () => {
    it.each([null, "not json", '{"after":"user-1"}', '{"unknown":1}'])(
      "answers an empty place for %s",
      async (stored) => {
        const repository = RedisNurturingEmailVerifiedSyncRepository.create({
          redis: memoryRedisDouble({ script: { get: async () => stored } }),
        });

        await expect(repository.getProgress()).resolves.toEqual({});
      },
    );
  });
});
