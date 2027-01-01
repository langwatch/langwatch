/**
 * @vitest-environment node
 * Which updates a stored-retention change sends, how the unfinished ones are counted, and how
 * waiting changes drain: the real ClickHouse, Group Queue and lease over the test servers.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { RETENTION_TABLE_CATEGORY_MAP } from "@langwatch/data-retention-contract/retention-tables";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  EventSourcing,
  InMemoryProcessStore,
  PipelineEventStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createScratchClickHouse,
  queryClientOver,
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
import { RedisRetentionRewriteLeaseRepository } from "../../repositories/redis/redis.retention-rewrite-lease.repository.ts";
import { MAX_UNFINISHED_REWRITES_PER_TABLE } from "../../services/stored-retention-pace.service.ts";
import {
  RETENTION_APPLIED_EVENT_TYPE,
  RETENTION_EXTENSION_AGGREGATE_TYPE,
  RETENTION_EXTENSION_PIPELINE_NAME,
} from "../retention-extension.events.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const organizationId = retentionTestGraph.organizationId ?? "";
const newProject = () => `project-${crypto.randomUUID().slice(0, 8)}`;

describe.skipIf(!scratchClickHouseUrl)("stored-retention updates on live ClickHouse", () => {
  let scratch: ScratchClickHouse;
  /** Without mutations_sync, as the app runs: an update is left running instead of awaited. */
  let unsynced: ClickHouseClient;
  let retroactive: ClickHouseRetroactiveRetentionRepository;

  const store = (table: string, rows: readonly { TenantId: string; days: number }[]) =>
    scratch.scoped.insert({
      table,
      format: "JSONEachRow",
      values: rows.map(({ TenantId, days }) => ({ TenantId, _retention_days: days })),
    });

  /** The tables with an update recorded for the project, finished or not. */
  const updatedTables = async (projectId: string): Promise<string[]> => {
    const result = await scratch.scoped.query({
      query:
        "SELECT table FROM system.mutations WHERE database = currentDatabase() " +
        "AND position(command, {projectId:String}) > 0 ORDER BY table",
      query_params: { projectId },
      format: "JSONEachRow",
    });
    return (await result.json<{ table: string }>()).map(({ table }) => table);
  };

  const daysOf = async (table: string, projectId: string): Promise<number[]> => {
    const result = await scratch.scoped.query({
      query: `SELECT _retention_days AS days FROM ${table} WHERE TenantId = {projectId:String}`,
      query_params: { projectId },
      format: "JSONEachRow",
    });
    return (await result.json<{ days: number }>()).map(({ days }) => days);
  };

  beforeAll(async () => {
    scratch = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_retention_pace",
    });
    const named = await scratch.scoped.query({
      query: "SELECT currentDatabase() AS database",
      format: "JSONEachRow",
    });
    const [{ database } = { database: "" }] = await named.json<{ database: string }>();
    unsynced = createClient({ url: scratchClickHouseUrl, database });
    for (const table of Object.keys(RETENTION_TABLE_CATEGORY_MAP)) {
      const columns =
        table === "event_log" ? "AggregateType String, AggregateId String, EventType String, " : "";
      await scratch.scoped.command({
        query: `CREATE TABLE ${table} (TenantId String, ${columns}_retention_days UInt16) ENGINE = MergeTree ORDER BY TenantId`,
      });
    }
    retroactive = ClickHouseRetroactiveRetentionRepository.create({
      clickhouse: queryClientOver(unsynced),
    });
  }, 120_000);

  afterAll(async () => {
    await unsynced?.close();
    await scratch?.drop();
  });

  describe("when a project has rows to change in one table only", () => {
    /** @scenario "A table without a row to change gets no update" */
    it.each([
      { mode: "raise", days: 91 },
      { mode: "apply", days: 21 },
    ])("updates that table alone on a $mode", async ({ mode, days }) => {
      const projectId = newProject();
      await store("stored_spans", [{ TenantId: projectId, days: 49 }]);
      const input = { projectId, category: "traces" as const, newRetentionDays: days };

      const { tables } = await (mode === "raise"
        ? retroactive.raiseRetention(input)
        : retroactive.triggerUpdate(input));

      expect(tables).toEqual(expect.arrayContaining(["event_log", "trace_summaries"]));
      expect(await updatedTables(projectId)).toEqual(["stored_spans"]);
      await vi.waitFor(
        async () => expect(await daysOf("stored_spans", projectId)).toEqual([days]),
        {
          timeout: 20_000,
          interval: 100,
        },
      );
    });
  });

  describe("when the project's rows have the new period already", () => {
    /** @scenario "A row of another project or on the new period already starts no update" */
    it("updates nothing, whatever another project holds", async () => {
      const [projectId, other] = [newProject(), newProject()];
      await store("stored_spans", [
        { TenantId: projectId, days: 91 },
        { TenantId: projectId, days: 0 },
        { TenantId: other, days: 14 },
      ]);

      await retroactive.raiseRetention({ projectId, category: "traces", newRetentionDays: 91 });

      expect(await updatedTables(projectId)).toEqual([]);
      expect(await daysOf("stored_spans", other)).toEqual([14]);
    });
  });

  describe("when an older apply runs after a newer one", () => {
    /** @scenario "An older apply that runs last sends no update" */
    it("sends no update and keeps the newer period", async () => {
      const projectId = newProject();
      await store("stored_spans", [{ TenantId: projectId, days: 49 }]);
      const graph = { ...retentionTestGraph, projectId };
      const app = createDataRetentionTestApp({
        repositories: {
          ...MemoryDataRetentionRepositories.create(),
          retroactive,
          directory: MemoryRetentionDirectory.create(graph),
          projectScopes: createDataRetentionTestProjectScopes(graph),
        },
      });
      const eventStore = EventStoreMemory.createForTesting();
      const own = PipelineEventStore.create({
        pipeline: RETENTION_EXTENSION_PIPELINE_NAME,
        log: () => eventStore,
      });
      own.bindTo({ aggregate: { type: RETENTION_EXTENSION_AGGREGATE_TYPE } });
      const eventing = new EventSourcing({
        eventStore,
        processStore: InMemoryProcessStore.createForTesting(),
      });
      const { commands } = eventing.register(
        app.retentionExtensionPipeline({ priorEvents: own.read }),
      );
      app.connectRetentionExtensionCommands(commands);
      const apply = (ask: {
        extensionId: string;
        askedRetentionDays: number;
        occurredAt: number;
      }) =>
        commands.applyRetentionExtension.send({
          tenantId: projectId,
          organizationId,
          projectId,
          category: "traces",
          mode: "apply",
          ...ask,
        });
      try {
        await apply({ extensionId: "newer", askedRetentionDays: 90, occurredAt: 2_000 });
        await vi.waitFor(
          async () => expect(await daysOf("stored_spans", projectId)).toEqual([90]),
          { timeout: 20_000, interval: 100 },
        );

        await apply({ extensionId: "older", askedRetentionDays: 365, occurredAt: 1_000 });

        expect(await updatedTables(projectId)).toEqual(["stored_spans"]);
        expect(await daysOf("stored_spans", projectId)).toEqual([90]);
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when updates of several projects are unfinished", () => {
    beforeEach(async () => {
      await unsynced.command({ query: "SYSTEM STOP MERGES suite_runs" });
      return async () => {
        await unsynced.command({ query: "SYSTEM START MERGES suite_runs" });
      };
    });

    /** @scenario "Unfinished updates are counted over every project" */
    it("counts the retention ones of the fullest table until they finish", async () => {
      const projects = [newProject(), newProject(), newProject()];
      await store(
        "suite_runs",
        projects.map((TenantId) => ({ TenantId, days: 14 })),
      );
      for (const projectId of projects) {
        await retroactive.raiseRetention({
          projectId,
          category: "scenarios",
          newRetentionDays: 91,
        });
      }
      await unsynced.command({ query: "ALTER TABLE suite_runs DELETE WHERE TenantId = 'absent'" });

      expect(await retroactive.countUnfinishedRewrites({})).toBe(3);

      await unsynced.command({ query: "SYSTEM START MERGES suite_runs" });
      await vi.waitFor(async () => expect(await retroactive.countUnfinishedRewrites({})).toBe(0), {
        timeout: 20_000,
        interval: 100,
      });
    });
  });

  describe.skipIf(!redisUrl)("when more changes wait than may be unfinished at once", () => {
    const projects = Array.from({ length: MAX_UNFINISHED_REWRITES_PER_TABLE + 4 }, newProject);
    const queueName = `test/retention-pace/${crypto.randomUUID().slice(0, 8)}`;
    const leaseKey = `{${queueName}}:lease`;
    let redis: Redis;
    let eventing: EventSourcing;
    let eventStore: ReturnType<typeof EventStoreMemory.createForTesting>;
    let mostUnfinished = 0;

    const appliedTimes = (): Promise<number[]> =>
      Promise.all(
        projects.map(async (projectId) => {
          const events = await eventStore.getEvents({
            aggregateId: projectId,
            context: { tenantId: createTenantId(projectId) },
            aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
          });
          return events.filter(({ type }) => type === RETENTION_APPLIED_EVENT_TYPE).length;
        }),
      );
    const appliedCount = async () => (await appliedTimes()).filter((times) => times > 0).length;

    beforeAll(async () => {
      redis = new IORedis(redisUrl ?? "", { maxRetriesPerRequest: 0 });
      await store(
        "trace_summaries",
        projects.map((TenantId) => ({ TenantId, days: 14 })),
      );
      await unsynced.command({ query: "SYSTEM STOP MERGES trace_summaries" });
      const count = retroactive.countUnfinishedRewrites.bind(retroactive);
      vi.spyOn(retroactive, "countUnfinishedRewrites").mockImplementation(async (target) => {
        const unfinished = await count(target);
        mostUnfinished = Math.max(mostUnfinished, unfinished);
        return unfinished;
      });
      const [first = "", ...siblings] = projects;
      const graph = { ...retentionTestGraph, projectId: first };
      const app = createDataRetentionTestApp({
        repositories: {
          ...MemoryDataRetentionRepositories.create(),
          retroactive,
          rewriteLease: RedisRetentionRewriteLeaseRepository.create({ redis, key: leaseKey }),
          directory: MemoryRetentionDirectory.create(graph),
          projectScopes: createDataRetentionTestProjectScopes(graph, siblings),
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
        app.retentionExtensionPipeline({ rewriteWaitMs: () => 1_000 }),
      );
      app.connectRetentionExtensionCommands(extension.commands);
      eventing.startConsumers();
      await eventing.globalQueue?.waitUntilReady();
      for (const projectId of projects) {
        await extension.commands.applyRetentionExtension.send({
          tenantId: projectId,
          organizationId,
          projectId,
          extensionId: "extension-1",
          category: "traces",
          mode: "raise",
          occurredAt: Date.now(),
        });
      }
    }, 60_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      await unsynced.command({ query: "SYSTEM START MERGES trace_summaries" });
      await eventing?.close().catch(() => {});
      const keys = (await redis?.keys(`{${queueName}}*`)) ?? [];
      if (keys.length > 0) await redis.del(...keys);
      await redis?.quit();
    });

    /** @scenario "Waiting changes all apply in the end" */
    it("stops at the limit, then applies each once as updates finish", async () => {
      await vi.waitFor(
        async () => expect(await appliedCount()).toBe(MAX_UNFINISHED_REWRITES_PER_TABLE),
        { timeout: 90_000, interval: 500 },
      );
      // Two more waits: the rest keep waiting while nothing finishes.
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(await appliedCount()).toBe(MAX_UNFINISHED_REWRITES_PER_TABLE);
      expect(await retroactive.countUnfinishedRewrites({})).toBe(MAX_UNFINISHED_REWRITES_PER_TABLE);

      await unsynced.command({ query: "SYSTEM START MERGES trace_summaries" });

      await vi.waitFor(async () => expect(await appliedTimes()).toEqual(projects.map(() => 1)), {
        timeout: 60_000,
        interval: 500,
      });
      expect(mostUnfinished).toBe(MAX_UNFINISHED_REWRITES_PER_TABLE);
      await vi.waitFor(
        async () => {
          for (const projectId of projects) {
            expect(await daysOf("trace_summaries", projectId)).toEqual([49]);
          }
        },
        { timeout: 30_000, interval: 500 },
      );
    }, 240_000);
  });
});
