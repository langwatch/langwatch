/**
 * @vitest-environment node
 * A raise refused by a rewrite still running waits on the worker's own queue: the real Group
 * Queue over Redis and a scratch database on the ClickHouse LANGWATCH_TEST_CLICKHOUSE_URL names.
 * @see modules/data-retention/specs/retention-apply-to-stored-data.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { RETENTION_TABLE_CATEGORY_MAP } from "@langwatch/data-retention-contract/retention-tables";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createScratchClickHouse,
  type ScratchClickHouse,
  scratchClickHouseUrl,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import {
  createDataRetentionTestApp,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { ClickHouseRetroactiveRetentionRepository } from "../../repositories/clickhouse/clickhouse.retroactive-retention.repository.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import {
  RETENTION_APPLIED_EVENT_TYPE,
  RETENTION_EXTENSION_AGGREGATE_TYPE,
} from "../retention-extension.events.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
// Its own project: system.mutations is server-wide, so a fixed id would see other runs' rewrites.
const graph = { ...retentionTestGraph, projectId: `project-${crypto.randomUUID().slice(0, 8)}` };
const { projectId } = graph;
const organizationId = graph.organizationId ?? "";
const categories = ["traces", "scenarios", "experiments"] as const;

describe.skipIf(!scratchClickHouseUrl || !redisUrl)(
  "a raise refused by a rewrite still running, on the worker's queue",
  () => {
    let scratch: ScratchClickHouse;
    let unsynced: ClickHouseClient;
    let redis: Redis;
    let eventing: EventSourcing;
    let eventStore: ReturnType<typeof EventStoreMemory.createForTesting>;
    const queueName = `test/retention-wait/${crypto.randomUUID().slice(0, 8)}`;
    const groupId = `${projectId}/command/applyRetentionExtension/${RETENTION_EXTENSION_AGGREGATE_TYPE}:${projectId}`;
    const keyPrefix = `{${queueName}}:gq:`;
    const meter = createRecordingMeterProvider();

    const applied = async (): Promise<string[]> =>
      (
        await eventStore.getEvents({
          aggregateId: projectId,
          context: { tenantId: createTenantId(projectId) },
          aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
        })
      )
        .filter((event) => event.type === RETENTION_APPLIED_EVENT_TYPE)
        .map((event) => String(Reflect.get(Object(event.data), "category")));

    beforeAll(async () => {
      scratch = await createScratchClickHouse({
        url: scratchClickHouseUrl ?? "",
        prefix: "test_retention_wait",
      });
      const [{ database } = { database: "" }] = await (
        await scratch.scoped.query({
          query: "SELECT currentDatabase() AS database",
          format: "JSONEachRow",
        })
      ).json<{ database: string }>();
      // Without mutations_sync, so the rewrite below is left running instead of awaited.
      unsynced = createClient({ url: scratchClickHouseUrl, database });
      await scratch.scoped.command({
        query:
          "CREATE TABLE event_log (TenantId String, AggregateType LowCardinality(String), " +
          "AggregateId String DEFAULT '', EventType LowCardinality(String), " +
          "_retention_days UInt16) ENGINE = MergeTree ORDER BY (TenantId, AggregateType)",
      });
      for (const table of Object.keys(RETENTION_TABLE_CATEGORY_MAP)) {
        if (table === "event_log") continue;
        await scratch.scoped.command({
          query: `CREATE TABLE ${table} (TenantId String, _retention_days UInt16) ENGINE = MergeTree ORDER BY TenantId`,
        });
        await scratch.scoped.insert({
          table,
          format: "JSONEachRow",
          values: [{ TenantId: projectId, _retention_days: 14 }],
        });
      }
      // An earlier rewrite of the project's stored spans, held running while merges are stopped.
      await unsynced.command({ query: "SYSTEM STOP MERGES stored_spans" });
      await unsynced.command({
        query: "ALTER TABLE stored_spans UPDATE _retention_days = 30 WHERE TenantId = {t:String}",
        query_params: { t: projectId },
      });

      meter.install();
      redis = new IORedis(redisUrl ?? "", { maxRetriesPerRequest: 0 });
      const app = createDataRetentionTestApp({
        repositories: {
          ...MemoryDataRetentionRepositories.create(),
          retroactive: ClickHouseRetroactiveRetentionRepository.create({
            clickhouse: scratch.queryClient,
          }),
          directory: MemoryRetentionDirectory.create(graph),
          projectScopes: createDataRetentionTestProjectScopes(graph, []),
        },
      });
      eventStore = EventStoreMemory.createForTesting();
      eventing = new EventSourcing({
        eventStore,
        processStore: InMemoryProcessStore.createForTesting(),
        queueName,
        queueFactory: createEventingGroupQueueFactory({
          dependencies: { redis },
          listedConsumer: true,
        }),
      });
      const extension = eventing.register(
        app.retentionExtensionPipeline({ rewriteWaitMs: () => 5_000 }),
      );
      app.connectRetentionExtensionCommands(extension.commands);
      eventing.startConsumers();
      await eventing.globalQueue?.waitUntilReady();

      for (const category of categories) {
        await extension.commands.applyRetentionExtension.send({
          tenantId: projectId,
          organizationId,
          projectId,
          extensionId: "extension-1",
          category,
          mode: "raise",
          occurredAt: Date.now(),
        });
      }
    }, 60_000);

    afterAll(async () => {
      meter.uninstall();
      await eventing?.close().catch(() => {});
      // Each cleanup settles on its own, so a ClickHouse failure still leaves Redis clean.
      const settled = await Promise.allSettled([
        (async () => {
          await unsynced?.command({ query: "SYSTEM START MERGES stored_spans" }).catch(() => {});
          await unsynced?.close();
          await scratch?.drop();
        })(),
        (async () => {
          const keys = (await redis?.keys(`{${queueName}}*`)) ?? [];
          if (keys.length > 0) await redis.del(...keys);
          await redis?.quit();
        })(),
      ]);
      const failed = settled.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    });

    /** @scenario "A raise waits for a running rewrite while the project's other categories apply" */
    it("raises the other categories meanwhile, waits on the first attempt, then applies once", async () => {
      // Well inside the traces raise's five-second wait: the wait holds nothing back.
      await vi.waitFor(
        async () => expect((await applied()).toSorted()).toEqual(["experiments", "scenarios"]),
        { timeout: 3_000, interval: 100 },
      );
      await vi.waitFor(
        () =>
          expect(
            meter.valueOf("gq_jobs_waited_total", { job_name: "applyRetentionExtension" }),
          ).toBeGreaterThanOrEqual(2),
        { timeout: 30_000, interval: 250 },
      );
      // Every wait ran on the first attempt: none of them was counted as a retry.
      expect(meter.valueOf("gq_jobs_retried_total", { job_name: "applyRetentionExtension" })).toBe(
        0,
      );
      expect(await redis.get(`${keyPrefix}group:${groupId}:attempt`)).toBeNull();
      expect(await redis.exists(`${keyPrefix}group:${groupId}:failstreak`)).toBe(0);
      expect(await redis.sismember(`${keyPrefix}blocked`, groupId)).toBe(0);

      await unsynced.command({ query: "SYSTEM START MERGES stored_spans" });

      await vi.waitFor(
        async () =>
          expect((await applied()).toSorted()).toEqual(["experiments", "scenarios", "traces"]),
        { timeout: 30_000, interval: 250 },
      );
    }, 90_000);
  },
);
