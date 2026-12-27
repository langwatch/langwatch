/** A follow-up job stays ahead of evaluations until it is claimed; specs/limited-groups.feature. */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";

import { type DispatchResult, GroupStagingScripts, RECONCILE_INTERVAL_MS } from "../scripts.ts";

const PROJECT = "project_a";
const LIMITED = [
  { prefix: "command/evaluation:", goesFirst: false },
  { prefix: "fold/evaluationRun/", goesFirst: true },
];
const evaluation = (index: number) => `${PROJECT}/command/evaluation:e${index}`;
const followUp = `${PROJECT}/fold/evaluationRun/evaluation:e0`;

let redis: Redis;
let queueName: string;
let prefix: string;

async function stage(params: {
  worker: GroupStagingScripts;
  groupIds: string[];
  atMs: number;
  job?: string;
}): Promise<void> {
  const { worker, groupIds, atMs, job = "job" } = params;
  await worker.stageBatch(
    groupIds.map((groupId, index) => ({
      stagedJobId: `${groupId}#${job}`,
      groupId,
      dispatchAfterMs: atMs + index,
      dedupId: "",
      dedupTtlMs: 0,
      jobDataJson: "{}",
    })),
  );
}

function dispatch(params: {
  worker: GroupStagingScripts;
  nowMs: number;
}): Promise<DispatchResult[]> {
  const { worker, nowMs } = params;
  return worker.dispatchBatch({ nowMs, activeTtlSec: 60, maxJobs: 50, limitedGroups: LIMITED });
}

const groupsOf = (claims: DispatchResult[]) => claims.map((claim) => claim.groupId);

/** Two evaluations hold the share of a cap of 3; two older ones and a follow-up job wait. */
async function shareIsFull() {
  const worker = new GroupStagingScripts(redis, queueName, { tenantConcurrencyCap: 3 });
  const nowMs = Date.now();
  await stage({ worker, groupIds: [0, 1, 2, 3].map(evaluation), atMs: nowMs });
  const claims = await dispatch({ worker, nowMs: nowMs + 50 });
  expect(groupsOf(claims)).toEqual([evaluation(0), evaluation(1)]);
  await stage({ worker, groupIds: [followUp], atMs: nowMs + 60 });
  expect(await dispatch({ worker, nowMs: nowMs + 61 })).toEqual([]);
  return { worker, nowMs: nowMs + 61, claims, dueMs: nowMs + 60 };
}

beforeAll(() => {
  redis = new IORedis(
    process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
    { maxRetriesPerRequest: 0 },
  );
});

beforeEach(() => {
  queueName = `{test/limited-first-order/${crypto.randomUUID().slice(0, 8)}}`;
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

describe("given a full share with older evaluations and a follow-up job waiting", () => {
  describe("when a slot gets free and the periodic check runs before the next claim", () => {
    /** @scenario "The periodic check keeps a follow-up job ahead of the evaluations" */
    it("dispatches the follow-up job, not the older evaluation", async () => {
      const { worker, nowMs, claims, dueMs } = await shareIsFull();

      await worker.complete(claims[0]!);
      const next = await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS });

      expect(groupsOf(next)).toEqual([followUp]);
      expect(next[0]?.originalScore).toBe(dueMs);
      await worker.complete(claims[1]!);
      const later = await dispatch({ worker, nowMs: nowMs + 2 * RECONCILE_INTERVAL_MS });
      expect(groupsOf(later)).toEqual([evaluation(2)]);
    });
  });

  describe("when both running evaluations complete before the next claim", () => {
    /** @scenario "The periodic check keeps a follow-up job ahead of the evaluations" */
    it("dispatches the follow-up job first and holds the share", async () => {
      const { worker, nowMs, claims } = await shareIsFull();

      for (const claim of claims) await worker.complete(claim);
      const next = await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS });

      expect(groupsOf(next)).toEqual([followUp, evaluation(2)]);
    });
  });

  describe("when the follow-up job is put back in line and loses its slot again", () => {
    /** @scenario "A follow-up job that waits a second time keeps its due time" */
    it("waits ahead of the evaluations at the time it was due", async () => {
      const { worker, nowMs, claims, dueMs } = await shareIsFull();
      await worker.complete(claims[0]!);
      const parkedKey = `${prefix}parked:${PROJECT}~limited`;
      const firstScore = dueMs - 1e13;
      expect(await redis.zscore(parkedKey, followUp)).toBeNull();

      // Another worker's claim took the slot first.
      for (const entry of [PROJECT, `${PROJECT}~limited`]) {
        await redis.zadd(`${prefix}tenant_active_z:${entry}`, nowMs + 60_000, evaluation(9));
      }
      await stage({ worker, groupIds: [followUp], atMs: nowMs, job: "second" });
      expect(await dispatch({ worker, nowMs: nowMs + 1 })).toEqual([]);

      expect(Number(await redis.zscore(parkedKey, followUp))).toBe(firstScore);
      expect((await redis.zrange(parkedKey, 0, 0))[0]).toBe(followUp);
    });
  });

  describe("when it is restored and an earlier job is staged into it before its claim", () => {
    /** @scenario "An earlier job staged into a restored follow-up group moves its due time" */
    it("goes first at the earlier due time", async () => {
      const { worker, nowMs, claims, dueMs } = await shareIsFull();
      await worker.complete(claims[0]!);

      await stage({ worker, groupIds: [followUp], atMs: dueMs - 20, job: "earlier" });

      expect(Number(await redis.zscore(`${prefix}ready`, followUp))).toBe(dueMs - 20 - 1e13);
      const next = await dispatch({ worker, nowMs: nowMs + 1 });
      expect(next).toMatchObject([{ groupId: followUp, originalScore: dueMs - 20 }]);
    });
  });

  describe("when the workers restart with a cap of 0", () => {
    /** @scenario "Turning the cap off gives a follow-up job its due time back" */
    it("dispatches everything that waits in the order it was due", async () => {
      const { nowMs } = await shareIsFull();
      const worker = new GroupStagingScripts(redis, queueName, { tenantConcurrencyCap: 0 });

      const next = await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS });

      expect(groupsOf(next)).toEqual([evaluation(2), evaluation(3), followUp]);
    });

    /** @scenario "Turning the cap off gives a follow-up job its due time back" */
    it("does so for a follow-up job that was restored before the restart", async () => {
      const { worker: capped, nowMs, claims } = await shareIsFull();
      await capped.complete(claims[0]!);
      const worker = new GroupStagingScripts(redis, queueName, { tenantConcurrencyCap: 0 });

      const next = await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS });

      expect(groupsOf(next)).toEqual([evaluation(2), evaluation(3), followUp]);
    });
  });
});
