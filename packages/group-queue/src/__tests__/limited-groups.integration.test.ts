/** Slow groups hold only part of their tenant's cap; specs/limited-groups.feature, ADR-094. */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { GroupQueueProcessor } from "../groupQueue.ts";
import { type DispatchResult, GroupStagingScripts, RECONCILE_INTERVAL_MS } from "../scripts.ts";
import { reapStrandedGroups } from "../tasks/reap-stranded-groups.task.ts";

const PROJECT = "project_a";
const LIMITED = [
  { prefix: "command/evaluation:", goesFirst: false },
  { prefix: "fold/evaluationRun/", goesFirst: true },
  { prefix: "command/recordEvaluationOutcome/", goesFirst: true },
];
const ACTIVE_TTL_SEC = 60;
const HOUR_MS = 60 * 60 * 1000;

let redis: Redis;
let queueName: string;
let prefix: string;

type Policy = ConstructorParameters<typeof GroupStagingScripts>[2];

const workerWith = (policy: Policy) => new GroupStagingScripts(redis, queueName, policy);
const evaluation = (index: number, project = PROJECT) => `${project}/command/evaluation:e${index}`;
const trace = (index: number, project = PROJECT) => `${project}/fold/trace:t${index}`;
/** A job an evaluation leaves behind: its result is folded and recorded on its trace. */
const followUp = (index: number | string) => `${PROJECT}/fold/evaluationRun/evaluation:e${index}`;
const outcome = (index: number | string) =>
  `${PROJECT}/command/recordEvaluationOutcome/trace:t${index}`;
const isFollowUp = (groupId: string) => /evaluationRun|recordEvaluationOutcome/.test(groupId);
const isEvaluation = (groupId: string) => groupId.includes("/command/evaluation:");
const upTo = (count: number) => Array.from({ length: count }, (_, index) => index);

/** The project's running groups, whichever kind. */
const running = (project = PROJECT) => redis.zrange(`${prefix}tenant_active_z:${project}`, 0, -1);
const waitingEvaluations = (project = PROJECT) =>
  redis.zrange(`${prefix}parked:${project}~limited`, 0, -1);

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
  slots?: number;
}): Promise<DispatchResult[]> {
  return params.worker.dispatchBatch({
    nowMs: params.nowMs,
    activeTtlSec: ACTIVE_TTL_SEC,
    maxJobs: params.slots ?? 500,
    limitedGroups: LIMITED,
  });
}

const groupsOf = (claims: DispatchResult[]) => claims.map((claim) => claim.groupId);

/** Dispatches and completes until nothing is left, and returns the jobs that ran. */
async function drain(params: {
  worker: GroupStagingScripts;
  claims: DispatchResult[];
  nowMs: number;
}): Promise<string[]> {
  const ran: string[] = [];
  let { claims } = params;
  let clock = params.nowMs;
  for (let idle = 0; idle < 3;) {
    for (const claim of claims) {
      ran.push(claim.stagedJobId);
      expect(await params.worker.complete(claim)).toBe(true);
    }
    idle = claims.length === 0 ? idle + 1 : 0;
    clock += claims.length === 0 ? RECONCILE_INTERVAL_MS : 1;
    claims = await dispatch({ worker: params.worker, nowMs: clock });
  }
  return ran;
}

beforeAll(() => {
  redis = new IORedis(
    process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
    { maxRetriesPerRequest: 0 },
  );
});

beforeEach(() => {
  queueName = `{test/limited-groups/${crypto.randomUUID().slice(0, 8)}}`;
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

describe("given a running consumer whose project has a cap of 10", () => {
  describe("when 30 evaluations that never end were sent before a trace", () => {
    /** @scenario "A trace sent behind a full evaluation backlog is dispatched at once" */
    it("runs the trace while the evaluations hold their share", async () => {
      const release = Promise.withResolvers<void>();
      const started: string[] = [];
      const queue = new GroupQueueProcessor<{ groupId: string }>(
        {
          name: queueName,
          groupKey: ({ groupId }) => groupId,
          identify: ({ groupId }) => `${groupId}#job`,
          limitedGroups: () => LIMITED,
          process: async ({ groupId }) => {
            started.push(groupId);
            if (isEvaluation(groupId)) await release.promise;
          },
        },
        redis,
        { consumerEnabled: true, policy: { tenantConcurrencyCap: 10 } },
      );
      onTestFinished(() => queue.close());
      await queue.waitUntilReady();

      await queue.sendBatch(upTo(30).map((index) => ({ groupId: evaluation(index) })));
      await vi.waitFor(() => expect(started).toHaveLength(8), { timeout: 10_000 });
      await queue.send({ groupId: trace(0) });
      await vi.waitFor(() => expect(started).toContain(trace(0)), { timeout: 10_000 });
      expect(started.filter(isEvaluation)).toHaveLength(8);

      release.resolve();
      await vi.waitFor(() => expect(started).toHaveLength(31), { timeout: 10_000 });
    });
  });
});

describe("given a project with a cap of 50", () => {
  describe("when 200 evaluations wait and hold all the slots they may", () => {
    /** @scenario "A trace sent behind a full evaluation backlog is dispatched at once" */
    it("dispatches a new trace on the next claim", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 50 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(200).map((index) => evaluation(index)), atMs: nowMs });
      const evaluations = await dispatch({ worker, nowMs: nowMs + 300 });
      await stage({ worker, groupIds: [trace(0)], atMs: nowMs + 301 });

      const next = await dispatch({ worker, nowMs: nowMs + 302 });

      expect(evaluations).toHaveLength(40);
      expect(groupsOf(next)).toEqual([trace(0)]);
      expect((await running()).filter(isEvaluation)).toHaveLength(40);
      expect(await waitingEvaluations()).toHaveLength(160);
    });
  });

  describe("when it has no evaluation", () => {
    /** @scenario "The other groups may use the whole cap" */
    it("dispatches traces up to the cap", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 50 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(60).map((index) => trace(index)), atMs: nowMs });

      expect(await dispatch({ worker, nowMs: nowMs + 100 })).toHaveLength(50);
    });
  });

  describe("when its evaluations hold their 40 slots", () => {
    /** @scenario "Running evaluations count toward the project's cap" */
    it("dispatches 10 of 20 traces", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 50 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(60).map((index) => evaluation(index)), atMs: nowMs });
      await dispatch({ worker, nowMs: nowMs + 100 });
      await stage({ worker, groupIds: upTo(20).map((index) => trace(index)), atMs: nowMs + 100 });

      const claims = await dispatch({ worker, nowMs: nowMs + 200 });

      expect(groupsOf(claims)).toEqual(upTo(10).map((index) => trace(index)));
      expect(await running()).toHaveLength(50);
    });
  });
});

describe("given a project at its cap with older evaluations and newer traces waiting", () => {
  describe("when its running groups complete", () => {
    /** @scenario "A freed slot goes to the oldest waiting group that may take it" */
    it("gives each freed slot to the oldest group whose kind has room", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 5 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(8).map((index) => evaluation(index)), atMs: nowMs });
      await stage({ worker, groupIds: upTo(4).map((index) => trace(index)), atMs: nowMs + 20 });
      const first = await dispatch({ worker, nowMs: nowMs + 100 });
      expect(groupsOf(first)).toEqual([...upTo(4).map((index) => evaluation(index)), trace(0)]);

      await worker.complete(first[4]!);
      const second = await dispatch({ worker, nowMs: nowMs + 101 });
      expect(groupsOf(second)).toEqual([trace(1)]);

      await worker.complete(first[0]!);
      const third = await dispatch({ worker, nowMs: nowMs + 102 });
      expect(groupsOf(third)).toEqual([evaluation(4)]);
    });
  });
});

describe("given a fair-dispatch level above the cap", () => {
  describe("when one busy project's evaluations are dispatched", () => {
    /** @scenario "The share follows the live fair-dispatch level" */
    it("lets them hold 80% of the level, idle slots included", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 5, globalConcurrencyBudget: 20 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(40).map((index) => evaluation(index)), atMs: nowMs });

      for (const step of [100, 200, 100 + RECONCILE_INTERVAL_MS, 200 + RECONCILE_INTERVAL_MS]) {
        await dispatch({ worker, nowMs: nowMs + step });
      }

      expect(await running()).toHaveLength(16);
      await stage({ worker, groupIds: [trace(0)], atMs: nowMs + 300 + RECONCILE_INTERVAL_MS });
      const next = await dispatch({ worker, nowMs: nowMs + 400 + RECONCILE_INTERVAL_MS });
      expect(groupsOf(next)).toEqual([trace(0)]);
    });
  });

  describe("when two busy projects share the budget and a worker has idle slots", () => {
    /** @scenario "Idle slots go to evaluations past their share of a low level" */
    it("runs more evaluations and still leaves a trace its part of the level", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 5, globalConcurrencyBudget: 40 });
      const nowMs = Date.now();
      for (const project of [PROJECT, "project_b"]) {
        await stage({
          worker,
          groupIds: upTo(60).map((index) => evaluation(index, project)),
          atMs: nowMs,
        });
      }
      for (const step of [200, 300, 200 + RECONCILE_INTERVAL_MS]) {
        await dispatch({ worker, nowMs: nowMs + step });
      }
      const level = Number(await redis.get(`${prefix}dynamic-cap`));
      expect(level).toBe(20);
      for (const step of upTo(4)) {
        await dispatch({ worker, nowMs: nowMs + 300 + RECONCILE_INTERVAL_MS + step });
      }
      expect((await running()).length).toBeGreaterThan(16);

      await stage({ worker, groupIds: [trace(0)], atMs: nowMs + 400 + RECONCILE_INTERVAL_MS });
      const next = await dispatch({ worker, nowMs: nowMs + 500 + RECONCILE_INTERVAL_MS, slots: 1 });
      expect(groupsOf(next)).toEqual([trace(0)]);
    });
  });
});

describe("given evaluations that leave follow-up jobs behind", () => {
  describe("when traces keep arriving while a backlog of 300 drains", () => {
    /** @scenario "New traces find slots while evaluations and their follow-up jobs wait" */
    it("claims each trace at once and starts evaluations only as fast as their jobs end", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 50 });
      const startMs = Date.now();
      const evaluations = upTo(300).map((index) => evaluation(index));
      await stage({ worker, groupIds: evaluations, atMs: startMs });

      const runningClaims: { claim: DispatchResult; endsAt: number }[] = [];
      const ran: string[] = [];
      const lateTraces: string[] = [];
      let mostLimited = 0;
      let mostWaiting = 0;
      let tick = 0;
      for (; ran.length < 1_500 && tick < 400; tick++) {
        const nowMs = startMs + 1_000 + tick * 10;
        for (const { claim } of runningClaims.filter(({ endsAt }) => endsAt === tick)) {
          if (isEvaluation(claim.groupId)) {
            const id = claim.groupId.split(":").at(-1)!;
            const left = ["a", "b"].flatMap((part) => [
              followUp(`${id}-${part}`),
              outcome(`${id}-${part}`),
            ]);
            await stage({ worker, groupIds: left, atMs: nowMs - 9 });
          }
          await worker.complete(claim);
          if (!claim.groupId.includes("/fold/trace:")) ran.push(claim.groupId);
        }
        const arrived = [trace(2 * tick), trace(2 * tick + 1)];
        await stage({ worker, groupIds: arrived, atMs: nowMs - 2 });

        const claims = await dispatch({ worker, nowMs });

        lateTraces.push(...arrived.filter((groupId) => !groupsOf(claims).includes(groupId)));
        for (const claim of claims) {
          runningClaims.push({ claim, endsAt: tick + (isEvaluation(claim.groupId) ? 5 : 1) });
        }
        const active = await running();
        mostLimited = Math.max(
          mostLimited,
          active.filter((groupId) => isEvaluation(groupId) || isFollowUp(groupId)).length,
        );
        const waiting = await waitingEvaluations();
        mostWaiting = Math.max(mostWaiting, waiting.filter(isFollowUp).length);
      }

      expect(lateTraces).toEqual([]);
      expect(mostLimited).toBe(40);
      // What the 40 running leave, and what the 40 that took the slots they freed leave.
      expect(mostWaiting).toBeLessThanOrEqual(2 * 40 * 4);
      expect(new Set(ran).size).toBe(1_500);
      expect(ran).toHaveLength(1_500);
    }, 60_000);
  });

  /** 4 evaluations running, 4 more and then a follow-up job waiting. */
  async function shareIsFull() {
    const worker = workerWith({ tenantConcurrencyCap: 5 });
    const nowMs = Date.now();
    await stage({ worker, groupIds: upTo(8).map((index) => evaluation(index)), atMs: nowMs });
    const claims = await dispatch({ worker, nowMs: nowMs + 50 });
    expect(claims).toHaveLength(4);
    await stage({ worker, groupIds: [followUp(0)], atMs: nowMs + 60 });
    expect(await dispatch({ worker, nowMs: nowMs + 61 })).toEqual([]);
    return { worker, nowMs: nowMs + 61, claims, dueMs: nowMs + 60 };
  }

  describe("when an evaluation completes with an older evaluation and a follow-up job waiting", () => {
    /** @scenario "A freed slot goes to a follow-up job before an older evaluation" */
    it("dispatches the follow-up job, then the evaluation", async () => {
      const { worker, nowMs, claims, dueMs } = await shareIsFull();

      await worker.complete(claims[0]!);
      expect(Number(await redis.zscore(`${prefix}ready`, followUp(0)))).toBe(dueMs);
      expect(groupsOf(await dispatch({ worker, nowMs: nowMs + 1 }))).toEqual([followUp(0)]);

      await worker.complete(claims[1]!);
      expect(groupsOf(await dispatch({ worker, nowMs: nowMs + 2 }))).toEqual([evaluation(4)]);
    });
  });

  describe("when the share has room but a follow-up job still waits", () => {
    /** @scenario "No new evaluation starts while a follow-up job has no slot" */
    it("parks a new evaluation and dispatches the follow-up job first", async () => {
      const { worker, nowMs, claims } = await shareIsFull();
      // A dead worker's slot lapses without a completion, so nothing takes a group out of the set.
      for (const entry of [PROJECT, `${PROJECT}~limited`]) {
        await redis.zadd(`${prefix}tenant_active_z:${entry}`, 1, claims[0]!.groupId);
      }
      await stage({ worker, groupIds: [evaluation(20)], atMs: nowMs - 30 });

      expect(await dispatch({ worker, nowMs: nowMs + 1 })).toEqual([]);
      expect(await waitingEvaluations()).toContain(evaluation(20));
      const next = await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS });
      expect(groupsOf(next)).toEqual([followUp(0)]);
    });
  });

  describe("when a second job is staged into the waiting follow-up group", () => {
    /** @scenario "A second job keeps a waiting follow-up group ahead of the evaluations" */
    it("still dispatches that group next", async () => {
      const { worker, nowMs, claims } = await shareIsFull();
      await stage({ worker, groupIds: [followUp(0)], atMs: nowMs, job: "second" });
      expect((await waitingEvaluations())[0]).toBe(followUp(0));

      await worker.complete(claims[0]!);
      expect(groupsOf(await dispatch({ worker, nowMs: nowMs + 1 }))).toEqual([followUp(0)]);
    });
  });
});

describe("given a cap the share does not change", () => {
  describe("when the cap is 0", () => {
    /** @scenario "A cap of zero applies no share" */
    it("dispatches every evaluation and parks nothing", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 0 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(20).map((index) => evaluation(index)), atMs: nowMs });

      expect(await dispatch({ worker, nowMs: nowMs + 100 })).toHaveLength(20);
      expect(await redis.exists(`${prefix}parked-tenants`)).toBe(0);
    });
  });

  describe("when the cap is 1", () => {
    /** @scenario "A cap of one is not split" */
    it("runs the evaluation, then the trace", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 1 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: [evaluation(0), trace(0)], atMs: nowMs });

      const first = await dispatch({ worker, nowMs: nowMs + 100 });
      expect(groupsOf(first)).toEqual([evaluation(0)]);
      expect(await dispatch({ worker, nowMs: nowMs + 101 })).toEqual([]);

      await worker.complete(first[0]!);
      expect(groupsOf(await dispatch({ worker, nowMs: nowMs + 102 }))).toEqual([trace(0)]);
    });
  });
});

describe("given a project whose evaluations are at their share with more waiting", () => {
  const ends: Record<string, (worker: GroupStagingScripts, claim: DispatchResult) => unknown> = {
    completes: (worker, claim) => worker.complete(claim),
    "waits out a retry": (worker, claim) =>
      worker.retryRestage({
        groupId: claim.groupId,
        stagedJobId: claim.stagedJobId,
        newStagedJobId: `${claim.stagedJobId}/retry`,
        dispatchAfterMs: Date.now() + HOUR_MS,
        jobDataJson: "{}",
        backoffMs: HOUR_MS,
        attemptTtlSec: 60,
        claimToken: claim.claimToken,
      }),
    "is blocked": (worker, claim) =>
      worker.restageAndBlock({
        groupId: claim.groupId,
        newStagedJobId: claim.stagedJobId,
        score: 1,
        jobDataJson: "{}",
        errorMessage: "failed",
        claimToken: claim.claimToken,
      }),
    "loses its worker": (_worker, claim) =>
      Promise.all(
        [`${PROJECT}~limited`, PROJECT].map((entry) =>
          redis.zadd(`${prefix}tenant_active_z:${entry}`, 1, claim.groupId),
        ),
      ),
  };

  describe("when one of them ends", () => {
    /** @scenario "An evaluation's slot is free after it ends" */
    it.each(Object.keys(ends))("dispatches a waiting one after it %s", async (end) => {
      const worker = workerWith({ tenantConcurrencyCap: 10 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: upTo(12).map((index) => evaluation(index)), atMs: nowMs });
      const first = await dispatch({ worker, nowMs: nowMs + 100 });
      expect(first).toHaveLength(8);

      await ends[end]!(worker, first[0]!);
      const claims = [
        ...(await dispatch({ worker, nowMs: nowMs + 100 + RECONCILE_INTERVAL_MS })),
        ...(await dispatch({ worker, nowMs: nowMs + 101 + RECONCILE_INTERVAL_MS })),
      ];

      expect(groupsOf(claims)).toEqual([evaluation(8)]);
      // The total caps the limited count, so a leftover entry only shows in the set itself.
      const counted = await redis.zrange(`${prefix}tenant_active_z:${PROJECT}~limited`, 0, -1);
      expect(counted).toHaveLength(8);
      expect(counted).not.toContain(first[0]!.groupId);
    });
  });

  describe("when its heartbeat renews a running one", () => {
    /** @scenario "A long evaluation keeps its slot while its heartbeat runs" */
    it("still counts it toward the share after its first expiry", async () => {
      const worker = workerWith({ tenantConcurrencyCap: 1 });
      const nowMs = Date.now();
      await stage({ worker, groupIds: [evaluation(0), evaluation(1)], atMs: nowMs });
      const [claim] = await dispatch({ worker, nowMs: nowMs + 100 });
      await worker.refreshActiveKey({ ...claim!, activeTtlSec: 10 * ACTIVE_TTL_SEC });

      const pastFirstExpiry = nowMs + 2 * ACTIVE_TTL_SEC * 1000;

      expect(await dispatch({ worker, nowMs: pastFirstExpiry })).toEqual([]);
      expect(await redis.zrange(`${prefix}tenant_active_z:${PROJECT}~limited`, 0, -1)).toEqual([
        evaluation(0),
      ]);
    });
  });
});

describe("given evaluations waiting over the share", () => {
  /** `waiting` evaluations parked behind the 8 that run. */
  async function parkedBacklog({ waiting, policy }: { waiting: number; policy?: Policy }) {
    const worker = workerWith({ tenantConcurrencyCap: 10, ...policy });
    const nowMs = Date.now();
    const groupIds = upTo(8 + waiting).map((index) => evaluation(index));
    await stage({ worker, groupIds, atMs: nowMs });
    const claims = await dispatch({ worker, nowMs: nowMs + 200 });
    expect(await waitingEvaluations()).toHaveLength(waiting);
    return { worker, nowMs: nowMs + 200, groupIds, claims };
  }

  describe("when the backlog is dispatched and completed until nothing is left", () => {
    /** @scenario "Every evaluation of a backlog runs once" */
    it("runs each once and leaves no parked set, count or mark", async () => {
      const { worker, nowMs, groupIds, claims } = await parkedBacklog({ waiting: 112 });
      const traces = upTo(30).map((index) => trace(index));
      await stage({ worker, groupIds: traces, atMs: nowMs });

      const ran = await drain({ worker, claims, nowMs: nowMs + 50 });

      expect(ran.toSorted()).toEqual(
        [...groupIds, ...traces].map((groupId) => `${groupId}#job`).toSorted(),
      );
      const left = await redis.keys(`${prefix}*`);
      const held = /:(parked:|parked-tenants$|lane-parked-groups$|tenant_active_z:)|:jobs$/;
      expect(left.filter((key) => held.test(key))).toEqual([]);
    });
  });

  describe("when a second job is staged into a waiting one", () => {
    /** @scenario "Another job for a waiting evaluation joins it where it waits" */
    it("keeps the group parked with both jobs", async () => {
      const { worker, nowMs, groupIds } = await parkedBacklog({ waiting: 3 });
      const last = groupIds.at(-1)!;

      await stage({ worker, groupIds: [last], atMs: nowMs, job: "second" });

      expect(await redis.zscore(`${prefix}ready`, last)).toBeNull();
      expect(await waitingEvaluations()).toContain(last);
      expect(await redis.zcard(`${prefix}group:${last}:jobs`)).toBe(2);
    });
  });

  describe("when the project is paused, then resumed", () => {
    /** @scenario "A paused project's evaluations stay parked until it resumes" */
    it("dispatches nothing until the pause is removed", async () => {
      const { worker, nowMs, claims } = await parkedBacklog({ waiting: 5 });
      await worker.addPauseKey(`tenant:${PROJECT}`);
      for (const claim of claims) await worker.complete(claim);

      expect(await dispatch({ worker, nowMs: nowMs + RECONCILE_INTERVAL_MS })).toEqual([]);
      expect(await waitingEvaluations()).toHaveLength(5);

      await worker.removePauseKey(`tenant:${PROJECT}`);
      const resumed = await drain({ worker, claims: [], nowMs: nowMs + 2 * RECONCILE_INTERVAL_MS });
      expect(resumed).toHaveLength(5);
    });
  });

  describe("when the project is at its backlog bound", () => {
    /** @scenario "The backlog bound counts waiting evaluations" */
    it("refuses a send that opens one more group", async () => {
      const { worker, nowMs } = await parkedBacklog({
        waiting: 5,
        policy: { tenantBacklogBound: 5 },
      });

      const reply = await worker.stage({
        stagedJobId: "new",
        groupId: trace(0),
        dispatchAfterMs: nowMs,
        dedupId: "",
        dedupTtlMs: 0,
        jobDataJson: "{}",
        boundTenantBacklog: true,
      });

      expect(reply).toMatchObject({ isNew: false, refused: true });
    });
  });

  describe("when the workers restart with a cap of 0", () => {
    /** @scenario "Turning the cap off drains the waiting evaluations" */
    it("dispatches every waiting evaluation", async () => {
      const { nowMs } = await parkedBacklog({ waiting: 30 });
      const worker = workerWith({ tenantConcurrencyCap: 0 });

      const ran = await drain({ worker, claims: [], nowMs: nowMs + RECONCILE_INTERVAL_MS });

      expect(ran).toHaveLength(30);
      expect(await waitingEvaluations()).toEqual([]);
    });
  });

  describe("when the stranded-group reaper runs hours later", () => {
    /** @scenario "The stranded-group reaper keeps waiting evaluations" */
    it("deletes none of them", async () => {
      const { groupIds } = await parkedBacklog({ waiting: 4 });

      const report = await reapStrandedGroups({
        redis,
        keyPrefix: prefix,
        apply: true,
        now: () => Date.now() + 24 * HOUR_MS,
      });

      expect(report.deletedGroups).toBe(0);
      expect(await redis.zcard(`${prefix}group:${groupIds.at(-1)!}:jobs`)).toBe(1);
    });
  });

  describe("when a worker of the previous release stages a second job into a waiting one", () => {
    /** @scenario "An evaluation the previous release put back in line keeps its other jobs" */
    it("parks it again after its first job, with no expiry on its keys", async () => {
      const { worker, nowMs, groupIds, claims } = await parkedBacklog({ waiting: 3 });
      const last = groupIds.at(-1)!;
      await stage({ worker, groupIds: [last], atMs: nowMs, job: "second" });
      // That release looks for the group in the tenant's own parked set only, so it also puts it
      // in ready, ahead of the others here.
      await redis.zadd(`${prefix}ready`, 1, last);
      await redis.zrem(`${prefix}tenant_active_z:${PROJECT}`, claims[0]!.groupId);
      await redis.zrem(`${prefix}tenant_active_z:${PROJECT}~limited`, claims[0]!.groupId);

      const [claim] = await dispatch({ worker, nowMs: nowMs + 1 });
      expect(claim?.groupId).toBe(last);
      expect(await waitingEvaluations()).not.toContain(last);
      expect(await redis.hexists(`${prefix}lane-parked-groups`, last)).toBe(0);

      await stage({ worker, groupIds: [evaluation(50)], atMs: nowMs - 100 });
      await worker.complete(claim!);
      await dispatch({ worker, nowMs: nowMs + 2 });
      await dispatch({ worker, nowMs: nowMs + 3 });
      await stage({ worker, groupIds: [last], atMs: nowMs + 4, job: "third" });

      expect(await waitingEvaluations()).toContain(last);
      expect(await redis.hget(`${prefix}lane-parked-groups`, last)).toBe("1");
      expect(await redis.pttl(`${prefix}group:${last}:jobs`)).toBe(-1);
      expect(await redis.pttl(`${prefix}group:${last}:data`)).toBe(-1);
    });
  });

  describe("when only workers of the previous release dispatch", () => {
    // That release has one parked set per tenant. It reads "<tenant>~limited" as one more tenant,
    // restores it to ready, and frees only the tenant's total when a job ends.
    async function restoreAsPreviousRelease() {
      for (const groupId of await waitingEvaluations()) {
        const score = await redis.zscore(`${prefix}parked:${PROJECT}~limited`, groupId);
        await redis.zadd(`${prefix}ready`, score!, groupId);
        await redis.zrem(`${prefix}parked:${PROJECT}~limited`, groupId);
      }
      await redis.srem(`${prefix}parked-tenants`, `${PROJECT}~limited`);
    }

    /** @scenario "A worker of the previous release dispatches the waiting evaluations" */
    it("runs each once, and a current worker clears what it left", async () => {
      const { worker, nowMs, groupIds, claims } = await parkedBacklog({ waiting: 20 });
      await restoreAsPreviousRelease();

      const ran = await drain({ worker, claims, nowMs: nowMs + 1 });

      expect(ran.toSorted()).toEqual(groupIds.map((groupId) => `${groupId}#job`).toSorted());
      expect(await redis.hlen(`${prefix}lane-parked-groups`)).toBe(0);
    });
  });
});
