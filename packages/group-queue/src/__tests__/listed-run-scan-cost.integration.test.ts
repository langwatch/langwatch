/**
 * A claim over a listed run looks at each candidate once and passes running groups by.
 * Spec: specs/listed-run-scan-cost.feature.
 */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GroupStagingScripts } from "../scripts.ts";

let redis: Redis;
let scripts: GroupStagingScripts;
const QUEUE_NAME = "{test/gq-listed-scan-cost}";
const LIST_KEY = `${QUEUE_NAME}:gq:listed:run`;
const CANDIDATES_KEY = `${LIST_KEY}:candidates`;

async function stage({ groupId, jobId, dueMs }: { groupId: string; jobId: string; dueMs: number }) {
  await scripts.stage({
    stagedJobId: jobId,
    groupId,
    dispatchAfterMs: dueMs,
    dedupId: "",
    dedupTtlMs: 0,
    jobDataJson: JSON.stringify({ jobId }),
  });
}

function claim({ nowMs, maxJobs }: { nowMs: number; maxJobs: number }) {
  return scripts.dispatchBatch({
    nowMs,
    activeTtlSec: 300,
    maxJobs,
    allowedGroupsKey: CANDIDATES_KEY,
    listKey: LIST_KEY,
  });
}

function zscoreCallsOf(stats: unknown): number {
  return Number(/cmdstat_zscore:calls=(\d+)/.exec(String(stats))?.[1] ?? 0);
}

/**
 * The ZSCORE calls one claim makes, one per candidate it looks at. Redis counts them for the
 * whole server, so both readings share the claim's transaction, where no other client runs.
 */
async function looksOfOneClaim(input: { nowMs: number; maxJobs: number }) {
  const readings: number[] = [];
  const measuring = Object.assign(redis.duplicate(), {
    evalsha: async (sha: string, numKeys: number, ...keysAndArgs: (string | number)[]) => {
      const replies = await redis
        .multi()
        .info("commandstats")
        .evalsha(sha, numKeys, ...keysAndArgs)
        .info("commandstats")
        .exec();
      const [before, claimed, after] = replies ?? [];
      if (claimed?.[0]) throw claimed[0];
      readings.push(zscoreCallsOf(after?.[1]) - zscoreCallsOf(before?.[1]));
      return claimed?.[1];
    },
  });
  try {
    scripts = new GroupStagingScripts(measuring, QUEUE_NAME);
    return { claimed: await claim(input), looks: readings.at(-1) };
  } finally {
    measuring.disconnect();
  }
}

async function deleteSuiteKeys(): Promise<void> {
  const keys = await redis.keys(`${QUEUE_NAME}*`);
  if (keys.length > 0) await redis.del(...keys);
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

describe("given a listed run's candidates", () => {
  /** @scenario "A claim passes over a group already running until its job completes" */
  it("passes a running group by until its completion brings it back with more work", async () => {
    const nowMs = Date.now();
    await stage({ groupId: "tenant/g1", jobId: "j1", dueMs: nowMs - 1_000 });
    await scripts.registerPreflightTargets({ targetKey: LIST_KEY, groupIds: ["tenant/g1"] });

    const [first] = await claim({ nowMs, maxJobs: 10 });
    expect(first?.stagedJobId).toBe("j1");
    await stage({ groupId: "tenant/g1", jobId: "j2", dueMs: nowMs - 500 });
    const runningScore = await redis.zscore(CANDIDATES_KEY, "tenant/g1");
    expect(Number(runningScore)).toBeGreaterThan(nowMs);

    expect(await claim({ nowMs: nowMs + 10, maxJobs: 10 })).toEqual([]);
    expect(await redis.zscore(CANDIDATES_KEY, "tenant/g1")).toBe(runningScore);

    const completed = await scripts.complete({
      groupId: "tenant/g1",
      stagedJobId: "j1",
      claimToken: first!.claimToken,
      candidatesKey: CANDIDATES_KEY,
    });
    expect(completed).toBe(true);
    expect(Number(await redis.zscore(CANDIDATES_KEY, "tenant/g1"))).toBe(nowMs - 500);

    const [second] = await claim({ nowMs: nowMs + 20, maxJobs: 10 });
    expect(second?.stagedJobId).toBe("j2");
  });

  /** @scenario "A job that succeeds clears its group's failure streak and retry attempt" */
  it("clears the failure streak and retry attempt when a job completes successfully", async () => {
    const nowMs = Date.now();
    const groupKey = `${QUEUE_NAME}:gq:group:tenant/g1`;
    await redis.set(`${groupKey}:failstreak`, "3");
    await redis.set(`${groupKey}:attempt`, "2");
    await stage({ groupId: "tenant/g1", jobId: "j1", dueMs: nowMs - 1_000 });
    await scripts.registerPreflightTargets({ targetKey: LIST_KEY, groupIds: ["tenant/g1"] });

    const [first] = await claim({ nowMs, maxJobs: 1 });
    const completed = await scripts.complete({
      groupId: "tenant/g1",
      stagedJobId: "j1",
      claimToken: first!.claimToken,
      endsRetryChain: true,
      candidatesKey: CANDIDATES_KEY,
    });

    expect(completed).toBe(true);
    expect(await redis.exists(`${groupKey}:failstreak`, `${groupKey}:attempt`)).toBe(0);
  });

  /** @scenario "A claim leaves a group parked at its tenant's cap out of the next claims" */
  it("scores a group the tenant cap parks seconds ahead, not due again at once", async () => {
    scripts = new GroupStagingScripts(redis, QUEUE_NAME, { tenantConcurrencyCap: 1 });
    const nowMs = Date.now();
    await stage({ groupId: "tenant/g1", jobId: "j1", dueMs: nowMs - 2_000 });
    await stage({ groupId: "tenant/g2", jobId: "j2", dueMs: nowMs - 1_000 });
    await scripts.registerPreflightTargets({
      targetKey: LIST_KEY,
      groupIds: ["tenant/g1", "tenant/g2"],
    });

    const claimed = await claim({ nowMs, maxJobs: 10 });

    expect(claimed.map((job) => job.stagedJobId)).toEqual(["j1"]);
    expect(await redis.zscore(`${QUEUE_NAME}:gq:parked:tenant`, "tenant/g2")).not.toBeNull();
    expect(Number(await redis.zscore(CANDIDATES_KEY, "tenant/g2"))).toBeGreaterThan(nowMs + 1_000);
  });

  /** @scenario "A claim leaves a blocked group out of the next claims" */
  it("scores a blocked group seconds ahead, not due again at once", async () => {
    const nowMs = Date.now();
    await stage({ groupId: "tenant/g1", jobId: "j1", dueMs: nowMs - 1_000 });
    await redis.sadd(`${QUEUE_NAME}:gq:blocked`, "tenant/g1");
    await scripts.registerPreflightTargets({ targetKey: LIST_KEY, groupIds: ["tenant/g1"] });

    expect(await claim({ nowMs, maxJobs: 10 })).toEqual([]);
    expect(Number(await redis.zscore(CANDIDATES_KEY, "tenant/g1"))).toBeGreaterThan(nowMs + 1_000);
  });

  /** @scenario "A claim over a listed run leaves other tenants' parked groups parked" */
  it("does not unpark groups past the tenant cap when it has free slots", async () => {
    scripts = new GroupStagingScripts(redis, QUEUE_NAME, {
      tenantConcurrencyCap: 1,
      globalConcurrencyBudget: 10,
    });
    const nowMs = Date.now();
    const parkedKey = `${QUEUE_NAME}:gq:parked:busy`;
    await stage({ groupId: "busy/g1", jobId: "busy-j1", dueMs: nowMs - 1_000 });
    await redis.zrem(`${QUEUE_NAME}:gq:ready`, "busy/g1");
    await redis.zadd(parkedKey, nowMs - 1_000, "busy/g1");
    await redis.sadd(`${QUEUE_NAME}:gq:parked-tenants`, "busy");
    // At its cap: one group already in flight, so only the cap override could unpark the other.
    await redis.zadd(`${QUEUE_NAME}:gq:tenant_active_z:busy`, nowMs + 60_000, "busy/g0");
    // The parked-group check just ran, so this claim neither re-runs it nor widens the cap.
    await redis.set(`${QUEUE_NAME}:gq:reconcile-ts`, String(nowMs));
    await stage({ groupId: "listed/g1", jobId: "j1", dueMs: nowMs - 1_000 });
    await scripts.registerPreflightTargets({ targetKey: LIST_KEY, groupIds: ["listed/g1"] });

    const claimed = await claim({ nowMs, maxJobs: 10 });

    expect(claimed.map((job) => job.stagedJobId)).toEqual(["j1"]);
    expect(await redis.zscore(parkedKey, "busy/g1")).not.toBeNull();
    expect(await redis.zscore(`${QUEUE_NAME}:gq:ready`, "busy/g1")).toBeNull();
  });

  /** @scenario "A claim with fewer due groups than free slots looks at each waiting group once" */
  it("looks at each of a hundred waiting groups once in one claim", async () => {
    const nowMs = Date.now();
    const groupIds = Array.from({ length: 100 }, (_, index) => `tenant${index}/g`);
    for (const groupId of groupIds) {
      await stage({ groupId, jobId: `${groupId}:j`, dueMs: nowMs + 3_600_000 });
    }
    // Loads the claim script: a transaction cannot fall back from EVALSHA to EVAL.
    await claim({ nowMs, maxJobs: 1 });
    await scripts.registerPreflightTargets({ targetKey: LIST_KEY, groupIds });

    const { claimed, looks } = await looksOfOneClaim({ nowMs, maxJobs: 1 });

    expect(claimed).toEqual([]);
    // The scan budget for one free slot is 1,500 looks.
    expect(looks).toBe(groupIds.length);
  });
});
