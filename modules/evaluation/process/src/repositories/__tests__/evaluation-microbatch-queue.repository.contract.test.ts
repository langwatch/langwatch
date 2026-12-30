/**
 * @vitest-environment node
 * The micro-batch queue's contract, run against the memory twin always and the Redis one when
 * `LANGWATCH_TEST_REDIS_URL` names a test Redis. ADR-246.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
import { generate } from "@langwatch/ksuid";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  MICROBATCH_QUEUE_TTL_MS,
  queuedTraceOf,
  type MicrobatchQueuedTrace,
} from "../../rules/evaluation-microbatch.rules.ts";
import type { EvaluationMicrobatchQueueRepository } from "../evaluation-microbatch-queue.repository.ts";
import { MemoryEvaluationMicrobatchQueueRepository } from "../memory/memory.evaluation-microbatch-queue.repository.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../redis/redis.evaluation-microbatch-queue.repository.ts";

type Backend = Readonly<{
  repository: () => EvaluationMicrobatchQueueRepository;
  projectId: () => string;
}>;

function entryOf({
  projectId,
  traceId,
  evaluationId = `evaluation-${traceId}`,
}: {
  projectId: string;
  traceId: string;
  evaluationId?: string;
}): MicrobatchQueuedTrace {
  return queuedTraceOf({
    tenantId: projectId,
    traceId,
    evaluationId,
    evaluatorId: "monitor-1",
    evaluatorType: "langevals/llm_boolean",
    occurredAt: 1_700_000_000_000,
  });
}

function contractCases(backend: Backend): void {
  const key = () => ({ projectId: backend.projectId(), monitorId: "monitor-1" });
  const enqueue = (traceId: string, now: number, maxQueued = 10) =>
    backend.repository().enqueue({
      ...key(),
      slot: traceId,
      entry: entryOf({ projectId: backend.projectId(), traceId }),
      now,
      maxQueued,
    });
  const due = (now: number, limit = 10) => backend.repository().takeDue({ ...key(), now, limit });
  const isListed = async () =>
    (await backend.repository().findProjects({ limit: 100_000 })).includes(backend.projectId());

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("queues a trace once, keeps its first entry, and refuses one past the cap", async () => {
    const repository = backend.repository();

    expect(await enqueue("t1", 1)).toBe("queued");
    await expect(
      repository.enqueue({
        ...key(),
        slot: "t1",
        entry: entryOf({ projectId: backend.projectId(), traceId: "t1", evaluationId: "second" }),
        now: 2,
        maxQueued: 10,
      }),
    ).resolves.toBe("present");
    expect(await enqueue("t2", 1, 1)).toBe("full");

    const [held] = await due(10);
    expect(held?.entry?.data.evaluationId).toBe("evaluation-t1");
    expect(await isListed()).toBe(true);
    expect(await repository.findMonitors({ projectId: backend.projectId() })).toEqual([
      "monitor-1",
    ]);
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("takes the oldest due traces first, up to the limit, and none not yet due", async () => {
    await enqueue("t-late", 30);
    await enqueue("t-b", 10);
    await enqueue("t-a", 10);
    await enqueue("t-early", 5);

    expect((await due(20, 2)).map((one) => one.slot)).toEqual(["t-early", "t-a"]);
    expect((await due(20)).map((one) => one.slot)).toEqual(["t-early", "t-a", "t-b"]);
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("writes back retried traces with their new due time, and never one that left", async () => {
    const repository = backend.repository();
    await enqueue("t1", 1);
    await enqueue("t2", 1);
    const [first, second] = await due(10);
    await repository.remove({ ...key(), slots: ["t2"] });

    await repository.retry({
      ...key(),
      traces: [
        { slot: "t1", entry: { ...first!.entry!, ticks: 1 } },
        { slot: "t2", entry: { ...second!.entry!, ticks: 1 } },
      ],
      dueAt: 50,
    });

    expect(await due(10)).toEqual([]);
    expect((await due(50)).map((one) => [one.slot, one.entry?.ticks])).toEqual([["t1", 1]]);
  });

  /** @scenario "A dependent run that already drained is not queued again" */
  it("keeps a remembered slot present after it drains, and forgets a plain one", async () => {
    const repository = backend.repository();
    const queueSlot = (slot: string, rememberMs?: number) =>
      repository.enqueue({
        ...key(),
        slot,
        entry: entryOf({ projectId: backend.projectId(), traceId: "t1" }),
        now: 1,
        maxQueued: 10,
        ...(rememberMs === undefined ? {} : { rememberMs }),
      });

    expect(await queueSlot("t1/run", 60_000)).toBe("queued");
    expect(await queueSlot("t1")).toBe("queued");
    await repository.remove({ ...key(), slots: ["t1/run", "t1"] });

    expect(await queueSlot("t1/run", 60_000)).toBe("present");
    expect(await queueSlot("t1")).toBe("queued");
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("drops an empty monitor on settling and keeps one that still holds traces", async () => {
    const repository = backend.repository();
    await enqueue("t1", 1);

    await repository.settleMonitor(key());
    expect(await repository.findMonitors({ projectId: backend.projectId() })).toEqual([
      "monitor-1",
    ]);

    await repository.remove({ ...key(), slots: ["t1"] });
    await repository.settleMonitor(key());
    expect(await repository.findMonitors({ projectId: backend.projectId() })).toEqual([]);
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("keeps a statement's first refusal until it is cleared, apart from any other", async () => {
    const repository = backend.repository();
    const refused = { ...key(), revision: 7, statement: "query" as const };

    expect(await repository.keepFirstRefusal({ ...refused, at: 100 })).toBe(100);
    expect(await repository.keepFirstRefusal({ ...refused, at: 200 })).toBe(100);
    expect(await repository.keepFirstRefusal({ ...refused, statement: "end", at: 200 })).toBe(200);
    expect(await repository.keepFirstRefusal({ ...refused, revision: 8, at: 300 })).toBe(300);

    await repository.clearRefusal(refused);
    expect(await repository.keepFirstRefusal({ ...refused, at: 400 })).toBe(400);
    expect(await repository.keepFirstRefusal({ ...refused, statement: "end", at: 500 })).toBe(200);
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("clears a monitor's traces and the monitor, then unlists the empty project", async () => {
    const repository = backend.repository();
    await enqueue("t1", 1);

    await repository.settleProject({ projectId: backend.projectId(), now: 2 });
    expect(await isListed()).toBe(true);

    await repository.clearMonitor(key());
    expect(await due(10)).toEqual([]);
    expect(await repository.findMonitors({ projectId: backend.projectId() })).toEqual([]);

    await repository.settleProject({ projectId: backend.projectId(), now: 3 });
    expect(await isListed()).toBe(false);
  });
}

describe("given the memory micro-batch queue", () => {
  let repository: EvaluationMicrobatchQueueRepository;

  beforeEach(() => {
    repository = MemoryEvaluationMicrobatchQueueRepository.create();
  });

  contractCases({ repository: () => repository, projectId: () => "project-1" });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("forgets a first refusal after a day, as Redis expires its key", async () => {
    const refused = { projectId: "project-1", monitorId: "monitor-1", revision: 7 };
    const statement = "query" as const;
    const expiresAt = 100 + MICROBATCH_QUEUE_TTL_MS;

    await repository.keepFirstRefusal({ ...refused, statement, at: 100 });
    expect(await repository.keepFirstRefusal({ ...refused, statement, at: expiresAt - 1 })).toBe(
      100,
    );
    expect(await repository.keepFirstRefusal({ ...refused, statement, at: expiresAt })).toBe(
      expiresAt,
    );
  });
});

describe("given a Redis whose project listing fails after the slot is written", () => {
  /** @scenario "A project listing that fails is reported, not answered as queued" */
  it("throws rather than answer queued, so the caller's retry lists the project", async () => {
    type Pipeline = ReturnType<RedisConnection["pipeline"]>;
    const chain: Pipeline = createApiFixture<Pipeline>({
      zadd: () => chain,
      pexpire: () => chain,
      exec: async () => [
        [new Error("ZADD refused"), null],
        [null, 1],
      ],
    });
    const repository = RedisEvaluationMicrobatchQueueRepository.create({
      redis: createApiFixture<RedisConnection>({
        eval: async () => "queued",
        pipeline: () => chain,
      }),
    });

    await expect(
      repository.enqueue({
        projectId: "project-1",
        monitorId: "monitor-1",
        slot: "t1",
        entry: entryOf({ projectId: "project-1", traceId: "t1" }),
        now: 1,
        maxQueued: 10,
      }),
    ).rejects.toThrow("ZADD refused");
  });
});

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("given the Redis micro-batch queue", () => {
  let redis: RedisConnection;
  let repository: EvaluationMicrobatchQueueRepository;
  let projectId = "";

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    repository = RedisEvaluationMicrobatchQueueRepository.create({ redis });
  });

  beforeEach(() => {
    projectId = `project_mbcontract_${generate("test").toString().toLowerCase()}`;
  });

  afterAll(async () => {
    const keys = await redis.keys("evaluation:microbatch:{project_mbcontract_*");
    if (keys.length > 0) await redis.del(...keys);
    const listed = await redis.zrange("evaluation:microbatch:projects", 0, -1);
    const ours = listed.filter((id) => id.startsWith("project_mbcontract_"));
    if (ours.length > 0) await redis.zrem("evaluation:microbatch:projects", ...ours);
    await redis.quit();
  });

  contractCases({ repository: () => repository, projectId: () => projectId });

  it("lists a project again on settling, every key it wrote kept on the queue's expiry", async () => {
    await repository.enqueue({
      projectId,
      monitorId: "monitor-1",
      slot: "t1",
      entry: entryOf({ projectId, traceId: "t1" }),
      now: 1,
      maxQueued: 10,
    });
    await redis.zrem("evaluation:microbatch:projects", projectId);

    await repository.settleProject({ projectId, now: 2 });

    expect(await repository.findProjects({ limit: 100_000 })).toContain(projectId);

    for (const name of [
      "evaluation:microbatch:projects",
      `evaluation:microbatch:{${projectId}}:queue:monitor-1`,
      `evaluation:microbatch:{${projectId}}:entries:monitor-1`,
      `evaluation:microbatch:{${projectId}}:monitors`,
    ]) {
      expect(await redis.pttl(name)).toBeGreaterThan(0);
    }
  });
});
