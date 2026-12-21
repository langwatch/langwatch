/**
 * @vitest-environment node
 * The trigger micro-batch queue's contract, run against the memory twin always and the Redis one
 * when `LANGWATCH_TEST_REDIS_URL` names a test Redis.
 * @see modules/automation/specs/trigger-query-microbatch.feature
 */
import { generate } from "@langwatch/ksuid";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { TriggerMicrobatchEntry } from "../../rules/automation-microbatch.rules.ts";
import type { AutomationMicrobatchQueueRepository } from "../automation-microbatch-queue.repository.ts";
import { MemoryAutomationMicrobatchQueueRepository } from "../memory/memory.automation-microbatch-queue.repository.ts";
import { RedisAutomationMicrobatchQueueRepository } from "../redis/redis.automation-microbatch-queue.repository.ts";

type Backend = Readonly<{
  repository: () => AutomationMicrobatchQueueRepository;
  projectId: () => string;
}>;

const entryOf = (traceId: string, occurredAt = 1_700_000_000_000): TriggerMicrobatchEntry => ({
  traceId,
  evaluationId: null,
  occurredAt,
  ticks: 0,
});

function contractCases(backend: Backend): void {
  const key = () => ({ projectId: backend.projectId(), subject: "traces" as const });
  const enqueue = (traceId: string, now: number, maxQueued = 10, occurredAt?: number) =>
    backend
      .repository()
      .enqueue({ ...key(), slot: traceId, entry: entryOf(traceId, occurredAt), now, maxQueued });
  const due = (now: number, limit = 10) => backend.repository().takeDue({ ...key(), now, limit });
  const isListed = async () =>
    (await backend.repository().findProjects({ limit: 100_000 })).includes(backend.projectId());

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("keeps an id's first entry, refuses one past the cap and lists the project until empty", async () => {
    const repository = backend.repository();

    expect(await enqueue("t1", 1, 10, 111)).toBe("queued");
    expect(await enqueue("t1", 2, 10, 222)).toBe("present");
    expect(await enqueue("t2", 1, 1)).toBe("full");

    const [held] = await due(10);
    expect(held).toEqual({ slot: "t1", entry: entryOf("t1", 111) });
    expect(await isListed()).toBe(true);

    await repository.retry({
      ...key(),
      entries: [{ slot: "t1", entry: { ...entryOf("t1", 111), ticks: 1 } }],
      dueAt: 50,
    });
    expect(await due(10)).toEqual([]);
    expect(await due(50)).toEqual([{ slot: "t1", entry: { ...entryOf("t1", 111), ticks: 1 } }]);

    await repository.settleProject({ projectId: backend.projectId(), now: 60 });
    expect(await isListed()).toBe(true);

    await repository.remove({ ...key(), slots: ["t1"] });
    expect(await due(100)).toEqual([]);
    await repository.settleProject({ projectId: backend.projectId(), now: 70 });
    expect(await isListed()).toBe(false);
  });

  it("takes the oldest due ids first, up to the limit, and clears a subject", async () => {
    const repository = backend.repository();
    await enqueue("t-late", 20);
    await enqueue("t-early", 10);
    await enqueue("t-future", 500);

    expect((await due(100, 1)).map(({ slot }) => slot)).toEqual(["t-early"]);
    expect((await due(100)).map(({ slot }) => slot)).toEqual(["t-early", "t-late"]);

    await repository.clear(key());
    expect(await due(1_000)).toEqual([]);
    await repository.settleProject({ projectId: backend.projectId(), now: 1_000 });
    expect(await isListed()).toBe(false);
  });

  /** @scenario "The memory and Redis micro-batch queues answer alike" */
  it("retires a taken id unless it was queued again after it was taken", async () => {
    const repository = backend.repository();
    await enqueue("t-quiet", 1);
    await enqueue("t-busy", 1);
    await due(10);
    expect(await enqueue("t-busy", 2, 10, 999)).toBe("present");

    await repository.retire({ ...key(), slots: ["t-quiet", "t-busy"] });

    expect(await due(10)).toEqual([{ slot: "t-busy", entry: entryOf("t-busy") }]);
    await repository.retire({ ...key(), slots: ["t-busy"] });
    expect(await due(10)).toEqual([]);
  });

  it("does not bring back an id removed before its retry", async () => {
    const repository = backend.repository();
    await enqueue("t1", 1);
    await repository.remove({ ...key(), slots: ["t1"] });
    await repository.retry({ ...key(), entries: [{ slot: "t1", entry: entryOf("t1") }], dueAt: 2 });

    expect(await due(100)).toEqual([]);
  });
}

describe("given the memory trigger micro-batch queue", () => {
  let repository: AutomationMicrobatchQueueRepository;

  beforeEach(() => {
    repository = MemoryAutomationMicrobatchQueueRepository.create();
  });

  contractCases({ repository: () => repository, projectId: () => "project-1" });
});

describe("given a Redis whose project listing fails after the slot is written", () => {
  /** @scenario "The memory and Redis micro-batch queues answer alike" */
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
    const redis = createApiFixture<RedisConnection>({
      eval: async () => "queued",
      pipeline: () => chain,
    });
    const repository = RedisAutomationMicrobatchQueueRepository.create({ connection: redis });

    await expect(
      repository.enqueue({
        projectId: "project-1",
        subject: "traces",
        slot: "t1",
        entry: entryOf("t1"),
        now: 1,
        maxQueued: 10,
      }),
    ).rejects.toThrow("ZADD refused");
  });
});

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

describe.skipIf(!redisUrl)("given the Redis trigger micro-batch queue", () => {
  let redis: RedisConnection;
  let repository: AutomationMicrobatchQueueRepository;
  let projectId = "";

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    repository = RedisAutomationMicrobatchQueueRepository.create({ connection: redis });
  });

  beforeEach(() => {
    projectId = `project_tmbcontract_${generate("test").toString().toLowerCase()}`;
  });

  afterAll(async () => {
    const keys = await redis.keys("automation:microbatch:{project_tmbcontract_*");
    if (keys.length > 0) await redis.del(...keys);
    const listed = await redis.zrange("automation:microbatch:projects", 0, -1);
    const ours = listed.filter((id) => id.startsWith("project_tmbcontract_"));
    if (ours.length > 0) await redis.zrem("automation:microbatch:projects", ...ours);
    await redis.quit();
  });

  contractCases({ repository: () => repository, projectId: () => projectId });
});
