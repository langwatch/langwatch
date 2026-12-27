/**
 * A limited job that keeps its place through a wait frees its slot of the share meanwhile;
 * specs/limited-groups.feature, specs/planned-wait.feature.
 */
import { nowEpochMs } from "@langwatch/time";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { GroupQueueError } from "../errors.ts";
import { GroupQueueProcessor } from "../groupQueue.ts";
import { headOfGroupScore } from "../readyScore.ts";
import { type DispatchResult, GroupStagingScripts } from "../scripts.ts";

type Job = { id: string; groupId: string };

const PROJECT = "project_a";
/** A cap of 2 leaves the limited groups one slot between them. */
const POLICY = { tenantConcurrencyCap: 2 };
const LIMITED = [{ prefix: "fold/evaluationRun/", goesFirst: true }];
const REBUILT = `${PROJECT}/fold/evaluationRun/evaluation:rebuilt`;
const OTHER_FOLD = `${PROJECT}/fold/evaluationRun/evaluation:other`;
const THIRD_FOLD = `${PROJECT}/fold/evaluationRun/evaluation:third`;
const WAIT_MS = 1_500;
/** Long enough for a slow machine to run one job before the wait is over. */
const LONG_WAIT_MS = 8_000;

let redis: Redis;
let queueName: string;
let prefix: string;

/** The project's running groups: all of them, and the limited ones. */
const running = async () => ({
  total: await redis.zrange(`${prefix}tenant_active_z:${PROJECT}`, 0, -1),
  limited: await redis.zrange(`${prefix}tenant_active_z:${PROJECT}~limited`, 0, -1),
});
const waitingLimited = () => redis.zrange(`${prefix}parked:${PROJECT}~limited`, 0, -1);

/** Every count, waiting set, mark and claim the queue keeps for these groups. */
const leftovers = async () => ({
  ...(await running()),
  waiting: await waitingLimited(),
  parkedTenants: await redis.smembers(`${prefix}parked-tenants`),
  claims: await redis.smembers(`${prefix}tenant-claims:${PROJECT}`),
  marks: await redis.hkeys(`${prefix}lane-parked-groups`),
  ready: await redis.zrange(`${prefix}ready`, 0, -1),
  pending: Number(await redis.get(`${prefix}stats:total-pending`)),
  held: await redis.exists(
    ...[REBUILT, OTHER_FOLD, THIRD_FOLD].flatMap((groupId) => [
      `${prefix}group:${groupId}:active`,
      `${prefix}group:${groupId}:claim`,
      `${prefix}group:${groupId}:claim:suspect`,
      `${prefix}group:${groupId}:claimed`,
      `${prefix}group:${groupId}:jobs`,
    ]),
  ),
});
const NOTHING_LEFT = {
  total: [],
  limited: [],
  waiting: [],
  parkedTenants: [],
  claims: [],
  marks: [],
  ready: [],
  pending: 0,
  held: 0,
};

function startQueue({
  process,
  consumerEnabled = true,
}: {
  process: (job: Job) => Promise<void>;
  consumerEnabled?: boolean;
}) {
  const stagedAt = nowEpochMs();
  const queue = new GroupQueueProcessor<Job>(
    {
      name: queueName,
      groupKey: ({ groupId }) => groupId,
      identify: ({ id }) => id,
      score: ({ id }) => stagedAt + (id === "behind" ? 1 : 0),
      keepsPlace: ({ id }) => id === "rebuild",
      limitedGroups: () => LIMITED,
      process,
    },
    redis,
    { consumerEnabled, policy: POLICY },
  );
  onTestFinished(() => queue.close().catch(() => {}));
  return queue;
}

/** What a worker does that claims the rebuild and is never heard of again. */
async function claimRebuild(activeTtlSec: number): Promise<DispatchResult> {
  const claims = await new GroupStagingScripts(redis, queueName, POLICY).dispatchBatch({
    nowMs: nowEpochMs(),
    activeTtlSec,
    maxJobs: 10,
    limitedGroups: LIMITED,
  });
  expect(claims.map((claim) => claim.stagedJobId)).toEqual(["rebuild"]);
  return claims[0]!;
}

async function waitAsDyingWorker({
  claim,
  waitMs,
}: {
  claim: DispatchResult;
  waitMs: number;
}): Promise<number> {
  const dueMs = nowEpochMs() + waitMs;
  const restaged = await new GroupStagingScripts(redis, queueName, POLICY).retryRestage({
    ...claim,
    newStagedJobId: claim.stagedJobId,
    dispatchAfterMs: dueMs,
    backoffMs: waitMs,
    attemptTtlSec: 60,
    heldScoreMs: headOfGroupScore(),
  });
  expect(restaged).toBe(true);
  return dueMs;
}

beforeAll(() => {
  redis = new IORedis(
    process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
    { maxRetriesPerRequest: 0 },
  );
});

beforeEach(() => {
  queueName = `{test/limited-wait/${crypto.randomUUID().slice(0, 8)}}`;
  prefix = `${queueName}:gq:`;
  const pattern = `${queueName}*`;
  onTestFinished(async () => {
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  });
});

afterAll(async () => {
  await redis.quit();
});

/** Starts a worker; `finish` waits for every job and lists the runs with the slot's holder. */
async function startAnotherWorker() {
  const runs: { id: string; atMs: number; limited: string[] }[] = [];
  const survivor = startQueue({
    process: async ({ id }) => {
      runs.push({ id, atMs: nowEpochMs(), limited: (await running()).limited });
    },
  });
  await survivor.waitUntilReady();
  const finish = async () => {
    await vi.waitFor(async () => expect(await leftovers()).toEqual(NOTHING_LEFT), {
      timeout: 20_000,
    });
    return runs;
  };
  return { finish };
}

describe("given one slot for limited groups, held by a job that keeps its place", () => {
  describe("when it waits while two other limited groups have no slot", () => {
    /** @scenario "A follow-up job that waits in its place lends its slot out once" */
    it("frees one slot, takes one again after the wait and leaves no count behind", async () => {
      const started: string[] = [];
      const limitedAtStart: string[][] = [];
      const mayWait = Promise.withResolvers<void>();
      const othersMayEnd = Promise.withResolvers<void>();
      let waits = 0;
      const queue = startQueue({
        process: async ({ id }) => {
          started.push(id);
          limitedAtStart.push((await running()).limited);
          if (id === "other" || id === "third") await othersMayEnd.promise;
          if (id !== "rebuild" || waits > 0) return;
          waits += 1;
          await mayWait.promise;
          throw new GroupQueueError({
            queueName,
            operation: "process",
            message: "ClickHouse still runs the delete",
            waiting: true,
            retryAfterMs: WAIT_MS,
          });
        },
      });
      // Runs before the queue closes, so a failed check leaves no job blocked.
      onTestFinished(() => {
        mayWait.resolve();
        othersMayEnd.resolve();
      });
      await queue.waitUntilReady();

      await queue.send({ id: "rebuild", groupId: REBUILT });
      await vi.waitFor(() => expect(started).toEqual(["rebuild"]), { timeout: 10_000 });
      await queue.send({ id: "behind", groupId: REBUILT });
      await queue.send({ id: "other", groupId: OTHER_FOLD });
      await queue.send({ id: "third", groupId: THIRD_FOLD });
      await vi.waitFor(async () => expect(await waitingLimited()).toHaveLength(2), {
        timeout: 10_000,
      });
      expect(await running()).toEqual({ total: [REBUILT], limited: [REBUILT] });

      mayWait.resolve();
      await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 10_000 });
      const [borrower, stillWaiting] =
        started[1] === "other" ? [OTHER_FOLD, THIRD_FOLD] : [THIRD_FOLD, OTHER_FOLD];
      expect(await running()).toEqual({ total: [borrower], limited: [borrower] });

      // The wait is over and its slot still lent: the rebuild joins the waiting groups.
      await vi.waitFor(
        async () =>
          expect((await waitingLimited()).toSorted()).toEqual([stillWaiting, REBUILT].toSorted()),
        { timeout: 15_000 },
      );
      // One slot was freed, not two, and the job behind the rebuild has not passed it.
      expect(started).toHaveLength(2);
      expect(await running()).toEqual({ total: [borrower], limited: [borrower] });

      othersMayEnd.resolve();
      await vi.waitFor(async () => expect(await leftovers()).toEqual(NOTHING_LEFT), {
        timeout: 20_000,
      });
      expect(started.toSorted()).toEqual(["behind", "other", "rebuild", "rebuild", "third"]);
      expect(started.indexOf("behind")).toBeGreaterThan(started.lastIndexOf("rebuild"));
      expect(limitedAtStart.map((groups) => groups.length)).toEqual([1, 1, 1, 1, 1]);
      expect(limitedAtStart[started.lastIndexOf("rebuild")]).toEqual([REBUILT]);
    }, 60_000);
  });

  describe("when its worker dies", () => {
    let producer: GroupQueueProcessor<Job>;

    beforeEach(async () => {
      producer = startQueue({ process: async () => {}, consumerEnabled: false });
      await producer.send({ id: "rebuild", groupId: REBUILT });
      await producer.send({ id: "behind", groupId: REBUILT });
    });

    /** @scenario "A follow-up job that waits in its place outlives its worker" */
    it("has another worker lend the slot out and run it after the wait", async () => {
      const claim = await claimRebuild(60);
      const survivor = await startAnotherWorker();
      await producer.send({ id: "other", groupId: OTHER_FOLD });
      await vi.waitFor(async () => expect(await waitingLimited()).toEqual([OTHER_FOLD]), {
        timeout: 10_000,
      });
      expect(await running()).toEqual({ total: [REBUILT], limited: [REBUILT] });

      const dueMs = await waitAsDyingWorker({ claim, waitMs: LONG_WAIT_MS });
      const runs = await survivor.finish();

      expect(runs.map(({ id }) => id)).toEqual(["other", "rebuild", "behind"]);
      expect(runs.map(({ limited }) => limited)).toEqual([[OTHER_FOLD], [REBUILT], [REBUILT]]);
      expect(runs[0]?.atMs).toBeLessThan(dueMs);
      expect(runs[1]?.atMs).toBeGreaterThanOrEqual(dueMs);
    }, 60_000);

    /** @scenario "A follow-up job that waited in its place outlives the worker that runs it again" */
    it("has another worker run it first in its group once the dead claim ran out", async () => {
      const dueMs = await waitAsDyingWorker({ claim: await claimRebuild(60), waitMs: WAIT_MS });
      expect(await running()).toEqual({ total: [], limited: [] });
      await vi.waitFor(
        async () => {
          expect(nowEpochMs()).toBeGreaterThan(dueMs);
          expect(await redis.exists(`${prefix}group:${REBUILT}:active`)).toBe(0);
        },
        { timeout: 10_000 },
      );
      await claimRebuild(2);
      expect(await running()).toEqual({ total: [REBUILT], limited: [REBUILT] });
      await producer.send({ id: "other", groupId: OTHER_FOLD });
      const runs = await (await startAnotherWorker()).finish();

      const ids = runs.map(({ id }) => id);
      expect(ids.toSorted()).toEqual(["behind", "other", "rebuild"]);
      expect(ids.indexOf("behind")).toBeGreaterThan(ids.indexOf("rebuild"));
      expect(runs.map(({ limited }) => limited)).toEqual(
        ids.map((id) => [id === "other" ? OTHER_FOLD : REBUILT]),
      );
    }, 60_000);
  });
});
