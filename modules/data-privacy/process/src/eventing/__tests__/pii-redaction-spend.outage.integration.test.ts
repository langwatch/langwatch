/**
 * @vitest-environment node
 * The same outages over the stores production uses: Postgres outbox rows, and the Redis queue
 * with every Postgres connection taken, as when background work saturates the database.
 * Spec: modules/data-privacy/specs/pii-redaction-billing.feature
 */
import { randomUUID } from "node:crypto";

import { createEventingGroupQueueFactory } from "@langwatch/eventing";
import { PrismaProcessStore } from "@langwatch/eventing/server";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  type PrismaConnection,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FailingQueue, paidPiiCaller } from "./fixtures/pii-redaction-spend-outage.fixture.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const QUEUE_NAMESPACE = "test/pii-spend-outage";

/** How long a send waits for the pool before its hand-off to Postgres is refused too. */
const POOL_WAIT_MS = 1_000;

/** One pooled connection and a one-second wait for it, so a case can take the whole pool. */
function onePooledConnection(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("connection_limit", "1");
  parsed.searchParams.set("pool_timeout", "1");
  return parsed.toString();
}

describe.skipIf(!databaseUrl || !redisUrl)("a priced PII call over Postgres and Redis", () => {
  let connection: PrismaConnection;
  let prisma: PrismaClient;
  let redis: RedisConnection;
  const callers: Awaited<ReturnType<typeof paidPiiCaller>>[] = [];

  beforeAll(() => {
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:test:pii-redaction-spend-outage"),
    }).connect(
      PrismaConfigService.create().resolve({
        databaseUrl: onePooledConnection(databaseUrl ?? ""),
        log: [],
      }),
    );
    prisma = connection.client as PrismaClient;
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterEach(async () => {
    for (const caller of callers.splice(0)) {
      await caller.eventing.close();
      await prisma.processManagerOutbox.deleteMany({
        where: { projectId: caller.organizationId },
      });
    }
    // Scoped to this suite's own keys, never flushdb().
    const keys = await redis.keys(`{${QUEUE_NAMESPACE}/*`);
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await redis.quit();
    await PrismaShutdownService.create().shutdown(connection);
  });

  async function caller(input: Omit<Parameters<typeof paidPiiCaller>[0], "processStore">) {
    const opened = await paidPiiCaller({
      ...input,
      processStore: PrismaProcessStore.create({ database: prisma }),
    });
    callers.push(opened);
    return opened;
  }

  /**
   * Runs `work` while a transaction holds the pool's only connection, and keeps holding it until
   * every write `work` left waiting for one was refused: nothing it abandoned lands afterwards.
   */
  function whilePostgresIsSaturated<Result>(work: () => Promise<Result>): Promise<Result> {
    return prisma.$transaction(
      async () => {
        await expect(
          prisma.processManagerOutbox.findFirst({ where: { projectId: "any" } }),
        ).rejects.toThrow(/timeout exceeded when trying to connect/);
        const result = await work();
        await new Promise((resolve) => setTimeout(resolve, 2 * POOL_WAIT_MS));
        return result;
      },
      { timeout: 30_000 },
    );
  }

  const outboxRowsOf = (organizationId: string) =>
    prisma.processManagerOutbox.findMany({
      where: { projectId: organizationId },
      select: { status: true },
    });

  /** @scenario "A priced fact whose write fails is recorded once the store is back, once" */
  it("keeps the fact in the outbox through a queue outage and records it once", async () => {
    const queue = new FailingQueue();
    const paid = await caller({ queueFactory: (definition) => queue.serve(definition) });
    queue.isDown = true;
    await paid.redact({ requestKey: "call-1" });
    // The same call retried by its caller while the queue is still down.
    await paid.redact({ requestKey: "call-1" });
    await paid.drainOutbox({ passes: 4 });
    expect(await paid.pricedFacts()).toEqual([]);

    queue.isDown = false;
    await paid.drainOutbox({ passes: 2 });
    await queue.drain({ rounds: 3 });

    expect(await paid.pricedFacts()).toHaveLength(1);
    expect(await outboxRowsOf(paid.organizationId)).toEqual([{ status: "dispatched" }]);
  });

  describe("given every Postgres connection is taken for the whole call", () => {
    /** An api process that only stages, and the worker that later drains the same queue. */
    async function apiAndWorker({ tenantBacklogBound }: { tenantBacklogBound: number }) {
      const queueName = `${QUEUE_NAMESPACE}/${randomUUID().slice(0, 8)}`;
      const eventStore = EventStoreMemory.createForTesting();
      const factoryOf = (consumersEnabled: boolean) =>
        createEventingGroupQueueFactory({
          dependencies: { redis, policy: { tenantBacklogBound } },
          consumersEnabled,
        });
      const api = await caller({ eventStore, queueName, queueFactory: factoryOf(false) });
      return {
        api,
        parkedKey: `{${queueName}}:gq:parked:${api.organizationId}`,
        startWorker: () =>
          caller({
            eventStore,
            queueName,
            organizationId: api.organizationId,
            queueFactory: factoryOf(true),
          }),
      };
    }

    /** @scenario "A priced fact the queue takes needs no database" */
    it("stages the fact without asking Postgres for a connection", async () => {
      const { api, startWorker } = await apiAndWorker({ tenantBacklogBound: 2 });

      await whilePostgresIsSaturated(() => api.redact({ requestKey: "call-1" }));

      await startWorker();
      await vi.waitFor(async () => expect(await api.pricedFacts()).toHaveLength(1));
    });

    /** @scenario "A priced fact is staged past the organization's backlog bound" */
    it("stages the fact of an organization at its backlog bound", async () => {
      const { api, parkedKey, startWorker } = await apiAndWorker({ tenantBacklogBound: 2 });
      await redis.zadd(parkedKey, 1, `${api.organizationId}/a`, 2, `${api.organizationId}/b`);

      await whilePostgresIsSaturated(() => api.redact({ requestKey: "call-1" }));

      expect(await outboxRowsOf(api.organizationId)).toEqual([]);
      await redis.del(parkedKey);
      await startWorker();
      await vi.waitFor(async () => expect(await api.pricedFacts()).toHaveLength(1), {
        timeout: 5_000,
      });
    });
  });
});
