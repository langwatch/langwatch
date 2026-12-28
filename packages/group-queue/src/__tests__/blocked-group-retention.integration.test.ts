/**
 * A blocked group holds the work its failure stopped, and keeps taking new jobs while an
 * operator decides: neither the group-key TTL nor the reaper may take that backlog.
 * @see specs/blocked-group-age.feature
 */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GroupStagingScripts } from "../scripts.ts";
import { reapStrandedGroups } from "../tasks/reap-stranded-groups.task.ts";

const QUEUE_NAME = "{test/blocked-group-retention}";
const SEVEN_HOURS_MS = 7 * 60 * 60 * 1000;
const BLOCKED = "project_A/automation/trigger:1";
const STRANDED = "project_Z/automation/trigger:9";

let redis: Redis;
let scripts: GroupStagingScripts;

const keyPrefix = () => `${QUEUE_NAME}:gq:`;
const jobsKey = (groupId: string) => `${keyPrefix()}group:${groupId}:jobs`;
const dataKey = (groupId: string) => `${keyPrefix()}group:${groupId}:data`;

function stage({ groupId, stagedJobId }: { groupId: string; stagedJobId: string }) {
  return scripts.stage({
    stagedJobId,
    groupId,
    dispatchAfterMs: 1000,
    dedupId: "",
    dedupTtlMs: 0,
    jobDataJson: JSON.stringify({ stagedJobId }),
    shouldExtend: true,
    shouldReplace: true,
  });
}

async function deleteSuiteKeys(): Promise<void> {
  const keys = await redis.keys(`${QUEUE_NAME}*`);
  if (keys.length > 0) await redis.del(...keys);
}

function requireSetup({ holds, what }: { holds: boolean; what: string }): void {
  if (!holds) throw new Error(`setup failed: ${what}`);
}

beforeAll(() => {
  redis = new IORedis(
    process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
    { maxRetriesPerRequest: 0 },
  );
});

beforeEach(async () => {
  await deleteSuiteKeys();
  scripts = new GroupStagingScripts(redis, QUEUE_NAME);
});

afterAll(async () => {
  await deleteSuiteKeys();
  await redis.quit();
});

describe("given a group blocked after its job used up its retries", () => {
  beforeEach(async () => {
    await stage({ groupId: BLOCKED, stagedJobId: "failed-1" });
    const claimed = await scripts.dispatch({ nowMs: 2000, activeTtlSec: 60 });
    requireSetup({ holds: claimed?.groupId === BLOCKED, what: "the group dispatches" });
    const blocked = await scripts.restageAndBlock({
      groupId: BLOCKED,
      newStagedJobId: claimed!.stagedJobId,
      score: 1000,
      jobDataJson: claimed!.jobDataJson,
      errorMessage: "retry budget spent",
      claimToken: claimed!.claimToken,
    });
    requireSetup({ holds: blocked, what: "the group is blocked" });
  });

  describe("when matches keep arriving and then the queue goes quiet for hours", () => {
    /** @scenario "A blocked group keeps its whole backlog through quiet hours and the reaper" */
    it("keeps every job without an expiry, and the reaper past its cutoff leaves it whole", async () => {
      for (const id of ["later-1", "later-2", "later-3"]) {
        await stage({ groupId: BLOCKED, stagedJobId: id });
      }
      await stage({ groupId: STRANDED, stagedJobId: "stranded-1" });
      await redis.zrem(`${keyPrefix()}ready`, STRANDED);

      expect(await redis.pttl(jobsKey(BLOCKED))).toBe(-1);
      expect(await redis.pttl(dataKey(BLOCKED))).toBe(-1);

      const report = await reapStrandedGroups({
        redis,
        keyPrefix: keyPrefix(),
        minAgeHours: 6,
        apply: true,
        now: () => 1000 + SEVEN_HOURS_MS,
      });

      expect(report.groups.map((group) => group.groupId)).toEqual([STRANDED]);
      expect(await redis.sismember(`${keyPrefix()}blocked`, BLOCKED)).toBe(1);
      expect(await redis.zcard(jobsKey(BLOCKED))).toBe(4);
      expect(await redis.hlen(dataKey(BLOCKED))).toBe(4);
      expect(await redis.hget(`${keyPrefix()}group:${BLOCKED}:error`, "blockedAt")).not.toBeNull();
    });
  });
});
