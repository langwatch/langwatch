/** One tenant's parked backlog is bounded at staging; specs/tenant-backlog-bound.feature. */

import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { GroupQueueRuntimeDefinition } from "../contracts.ts";
import { GroupQueueProcessor } from "../groupQueue.ts";
import { GroupStagingScripts, type StageBatchJob } from "../scripts.ts";

let redis: Redis;

beforeAll(() => {
  const url = process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL;
  redis = new IORedis(url ?? "redis://localhost:6379", {
    maxRetriesPerRequest: 0,
  });
});

afterAll(async () => {
  await redis.quit();
});

/** A queue of its own per test, its keys deleted when the test ends. */
function freshQueue(onTestFinished: (fn: () => Promise<void>) => void): {
  name: string;
  prefix: string;
} {
  const name = `{test/tenant-backlog/${crypto.randomUUID().slice(0, 8)}}`;
  onTestFinished(async () => {
    const keys = await redis.keys(`${name}*`);
    if (keys.length > 0) await redis.del(...keys);
  });
  return { name, prefix: `${name}:gq:` };
}

/** Parks `count` groups for the tenant, as dispatch does once the tenant is over its cap. */
async function parkGroups({
  prefix,
  tenantId,
  count,
}: {
  prefix: string;
  tenantId: string;
  count: number;
}): Promise<void> {
  for (let index = 0; index < count; index++) {
    const groupId = `${tenantId}/parked-${index}`;
    await redis.zadd(`${prefix}group:${groupId}:jobs`, 1000, `parked-job-${index}`);
    await redis.zadd(`${prefix}parked:${tenantId}`, 1000, groupId);
  }
}

function job(overrides: Partial<StageBatchJob> & Pick<StageBatchJob, "groupId">): StageBatchJob {
  return {
    stagedJobId: `job-${crypto.randomUUID().slice(0, 8)}`,
    dispatchAfterMs: 1000,
    dedupId: "",
    dedupTtlMs: 0,
    jobDataJson: JSON.stringify({ hello: "world" }),
    shouldExtend: true,
    shouldReplace: true,
    ...overrides,
  };
}

describe("staging under a tenant backlog bound", () => {
  describe("given a tenant whose parked groups reached the bound", () => {
    let prefix: string;
    let scripts: GroupStagingScripts;

    beforeEach(async () => {
      const queue = freshQueue(onTestFinished);
      prefix = queue.prefix;
      scripts = new GroupStagingScripts(redis, queue.name, { tenantBacklogBound: 2 });
      await parkGroups({ prefix, tenantId: "proj_noisy", count: 2 });
    });

    /** @scenario "A send that would open a new group for a tenant at its backlog bound is refused" */
    it("refuses a job that opens a new group and writes nothing", async () => {
      const result = await scripts.stage({
        ...job({ groupId: "proj_noisy/trace-new" }),
        boundTenantBacklog: true,
      });

      expect(result).toMatchObject({ isNew: false, refused: true });
      expect(await redis.exists(`${prefix}group:proj_noisy/trace-new:jobs`)).toBe(0);
      expect(await redis.exists(`${prefix}group:proj_noisy/trace-new:data`)).toBe(0);
      expect(await redis.get(`${prefix}stats:total-pending`)).toBeNull();
    });

    /** @scenario "A tenant at its backlog bound still adds to the groups it already has" */
    it("stages a job into a group the tenant already has", async () => {
      const result = await scripts.stage({
        ...job({ groupId: "proj_noisy/parked-0" }),
        boundTenantBacklog: true,
      });

      expect(result).toMatchObject({ isNew: true, refused: false });
      expect(await redis.zcard(`${prefix}group:proj_noisy/parked-0:jobs`)).toBe(2);
    });

    /** @scenario "Other tenants stage as before while one tenant is at its backlog bound" */
    it("stages another tenant's new group", async () => {
      const result = await scripts.stage({
        ...job({ groupId: "proj_quiet/trace-1" }),
        boundTenantBacklog: true,
      });

      expect(result).toMatchObject({ isNew: true, refused: false });
    });

    /** @scenario "A repeat its dedup key squashes is never refused" */
    it("squashes a repeat of a dispatched job whose dedup key is still alive", async () => {
      await redis.set(`${prefix}dedup:trace-done`, "dispatched-job", "PX", 30_000);
      const repeat = job({
        groupId: "proj_noisy/trace-done",
        dedupId: "trace-done",
        dedupTtlMs: 30_000,
        shouldSurviveDispatch: true,
      });

      const single = await scripts.stage({ ...repeat, boundTenantBacklog: true });
      const batch = await scripts.stageBatch([repeat], { boundTenantBacklog: "whole" });

      expect(single).toMatchObject({ isNew: false, refused: false });
      expect(batch).toMatchObject({ refused: false, outcomes: ["deduplicated"] });
      expect(await redis.exists(`${prefix}group:proj_noisy/trace-done:jobs`)).toBe(0);
    });

    /** @scenario "A group whose claim outlived its active key still takes jobs at the bound" */
    it("stages a job into a group held only by a claim record", async () => {
      await redis.hset(`${prefix}group:proj_noisy/trace-claimed:claimed`, "token", "worker-1");

      const result = await scripts.stage({
        ...job({ groupId: "proj_noisy/trace-claimed" }),
        boundTenantBacklog: true,
      });

      expect(result).toMatchObject({ isNew: true, refused: false });
    });

    /** @scenario "A restage and a send that does not ask for the bound are never refused" */
    it("stages a job whose caller does not ask for the bound, such as a restage", async () => {
      const result = await scripts.stage(job({ groupId: "proj_noisy/trace-new" }));

      expect(result).toMatchObject({ isNew: true, refused: false });
    });

    /** @scenario "A batch holding a job that would open a new group for a tenant at its bound is refused whole" */
    it("refuses the whole batch and stages none of it", async () => {
      const result = await scripts.stageBatch(
        [job({ groupId: "proj_quiet/trace-1" }), job({ groupId: "proj_noisy/trace-new" })],
        { boundTenantBacklog: "whole" },
      );

      expect(result).toMatchObject({ refused: true, newStagedCount: 0 });
      expect(await redis.exists(`${prefix}group:proj_quiet/trace-1:jobs`)).toBe(0);
      expect(await redis.exists(`${prefix}group:proj_noisy/trace-new:jobs`)).toBe(0);
    });
  });

  describe("given a tenant below the bound", () => {
    /** @scenario "Other tenants stage as before while one tenant is at its backlog bound" */
    it("stages a new group", async ({ onTestFinished }) => {
      const { name, prefix } = freshQueue(onTestFinished);
      const scripts = new GroupStagingScripts(redis, name, { tenantBacklogBound: 3 });
      await parkGroups({ prefix, tenantId: "proj_noisy", count: 2 });

      const single = await scripts.stage({
        ...job({ groupId: "proj_noisy/trace-new" }),
        boundTenantBacklog: true,
      });
      const batch = await scripts.stageBatch([job({ groupId: "proj_noisy/trace-other" })], {
        boundTenantBacklog: "whole",
      });

      expect(single).toMatchObject({ refused: false, isNew: true });
      expect(batch).toMatchObject({ refused: false, newStagedCount: 1 });
    });
  });

  describe("given no bound in the policy", () => {
    /** @scenario "The backlog bound is an operator setting, on by default" */
    it("refuses a new group once the tenant has 20000 parked groups", async ({
      onTestFinished,
    }) => {
      const { name, prefix } = freshQueue(onTestFinished);
      const scripts = new GroupStagingScripts(redis, name, {});
      const members = Array.from({ length: 19_999 }, (_, index) => [1000, `proj_bulk/p-${index}`]);
      await redis.zadd(`${prefix}parked:proj_bulk`, ...members.flat());

      const below = await scripts.stage({
        ...job({ groupId: "proj_bulk/trace-a" }),
        boundTenantBacklog: true,
      });
      await redis.zadd(`${prefix}parked:proj_bulk`, 1000, "proj_bulk/p-last");
      const atBound = await scripts.stage({
        ...job({ groupId: "proj_bulk/trace-b" }),
        boundTenantBacklog: true,
      });

      expect(below).toMatchObject({ refused: false });
      expect(atBound).toMatchObject({ refused: true });
    });
  });

  describe("given no bound", () => {
    /** @scenario "A bound of zero turns the check off" */
    it("stages a new group however many groups the tenant has parked", async ({
      onTestFinished,
    }) => {
      const { name, prefix } = freshQueue(onTestFinished);
      const scripts = new GroupStagingScripts(redis, name, { tenantBacklogBound: 0 });
      await parkGroups({ prefix, tenantId: "proj_noisy", count: 3 });

      const result = await scripts.stage({
        ...job({ groupId: "proj_noisy/trace-new" }),
        boundTenantBacklog: true,
      });

      expect(result).toMatchObject({ refused: false, isNew: true });
    });
  });
});

describe("GroupQueueProcessor sends under a tenant backlog bound", () => {
  type Payload = { id: string; groupId: string };
  const processed: string[] = [];

  function queueOf(name: string) {
    const definition: GroupQueueRuntimeDefinition<Payload> = {
      name,
      groupKey: (payload) => payload.groupId,
      identify: (payload) => payload.id,
      process: async (payload) => {
        processed.push(payload.id);
      },
    };
    return new GroupQueueProcessor<Payload>(definition, redis, {
      policy: { tenantBacklogBound: 1 },
    });
  }

  /** @scenario "A refused send names a retryable wait so its caller hands it to a slower lane" */
  it("refuses send, sendBatch and the refused sendEach jobs with a retryable backlog error", async ({
    onTestFinished,
  }) => {
    const { name, prefix } = freshQueue(onTestFinished);
    const queue = queueOf(name);
    onTestFinished(() => queue.close().catch(() => {}));
    await parkGroups({ prefix, tenantId: "proj_noisy", count: 1 });
    const backlogFull = {
      name: "TenantBacklogFullError",
      retryable: true,
      retryAfterMs: expect.any(Number),
    };

    await expect(queue.send({ id: "a", groupId: "proj_noisy/new-a" })).rejects.toMatchObject(
      backlogFull,
    );
    await expect(queue.sendBatch([{ id: "b", groupId: "proj_noisy/new-b" }])).rejects.toMatchObject(
      backlogFull,
    );
    const answers = await queue.sendEach([
      { id: "c", groupId: "proj_quiet/new-c" },
      { id: "d", groupId: "proj_noisy/new-d" },
    ]);

    expect(answers).toEqual([
      { status: "staged" },
      { status: "rejected", error: expect.objectContaining(backlogFull) },
    ]);
    expect(await redis.exists(`${prefix}group:proj_noisy/new-a:jobs`)).toBe(0);
    expect(await redis.exists(`${prefix}group:proj_noisy/new-d:jobs`)).toBe(0);
    await vi.waitFor(() => expect(processed).toEqual(["c"]));
  });

  /** @scenario "Work owed for data already held is never refused" */
  it("stages exempt sends of new groups past the bound", async ({ onTestFinished }) => {
    const { name, prefix } = freshQueue(onTestFinished);
    // No consumer, so the parked group stays parked and the bound stays reached.
    const queue = new GroupQueueProcessor<Payload>(
      {
        name,
        groupKey: (payload) => payload.groupId,
        identify: (payload) => payload.id,
        process: async () => {},
      },
      redis,
      { consumerEnabled: false, policy: { tenantBacklogBound: 1 } },
    );
    onTestFinished(() => queue.close().catch(() => {}));
    await parkGroups({ prefix, tenantId: "proj_noisy", count: 1 });
    const exempt = { exemptFromBacklogBound: true };

    await expect(queue.send({ id: "x", groupId: "proj_noisy/new-x" })).rejects.toMatchObject({
      name: "TenantBacklogFullError",
    });
    await queue.send({ id: "e", groupId: "proj_noisy/new-e" }, exempt);
    await queue.sendBatch([{ id: "f", groupId: "proj_noisy/new-f" }], exempt);
    const answers = await queue.sendEach([{ id: "g", groupId: "proj_noisy/new-g" }], exempt);

    expect(answers).toEqual([{ status: "staged" }]);
    for (const group of ["new-e", "new-f", "new-g"]) {
      expect(await redis.zcard(`${prefix}group:proj_noisy/${group}:jobs`)).toBe(1);
    }
  });
});
