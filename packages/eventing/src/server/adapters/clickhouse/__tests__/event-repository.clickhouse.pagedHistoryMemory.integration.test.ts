/** @vitest-environment node */

/**
 * A page of a long history from a real ClickHouse event log: flat memory as the history grows,
 * every event once in page order, and no page cut short by an event stored mid-read.
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTenantId } from "../../../../domain/tenantId.ts";
import type { Event } from "../../../../domain/types.ts";
import { UndeletableMemoryFoldStore } from "../../../../projections/__tests__/memoryFoldStore.fixture.ts";
import { wireFoldEventLoaders } from "../../../../projections/eventLogLoaders.ts";
import type { FoldProjectionDefinition } from "../../../../projections/foldProjection.types.ts";
import { FoldProjectionExecutor } from "../../../../projections/foldProjectionExecutor.ts";
import {
  compareEventLogPagePositions,
  type EventLogPageCursor,
} from "../../../../stores/event-log-page-order.ts";
import { recordToEvent } from "../../../../stores/eventStoreUtils.ts";
import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import type { EventingClickHouseClientResolver } from "../../../clickhouse-client-resolver.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventRepository } from "../event-repository.clickhouse.ts";
import { EventingClickHouseEventStore } from "../event-store.clickhouse.ts";

const tenantId = `${randomUUID()}-paged-history`;
const AGGREGATE_TYPE = "coding_agent_session";
const PAGE = 1_000;
/** Each aggregate's history lands in this many parts, so only its length differs. */
const PARTS = 8;
const SHORT = 10_000;
const LONG = 50_000;
/** Keys stored twice, in a later part, as an unmerged re-send leaves them. */
const RESENT = 300;
const RACED = 16;
const RACED_PAGE = 8;
/** ClickHouse waits this long before each parts snapshot a read takes (a debug setting). */
const SNAPSHOT_DELAY_MS = 5_000;
const MIB = 1024 * 1024;
/** Each read's memory cap in the rebuild case: well under what the long history's payloads take. */
const REBUILD_CAP_BYTES = 64 * MIB;
const BASE_MS = Date.UTC(2026, 10, 2);

let driver: QueryDriver;
let clickhouse: ClickHouseQueryClient;

/** One stored event, with facts about the size of a coding-agent span's. */
function recordOf({
  aggregateId,
  index,
  copy = 0,
}: {
  aggregateId: string;
  index: number;
  copy?: number;
}): EventRecord {
  const at = BASE_MS + index * 1_000 + copy;
  return {
    TenantId: tenantId,
    AggregateType: AGGREGATE_TYPE,
    AggregateId: aggregateId,
    EventId: `${aggregateId}-${index}-${copy}`,
    EventTimestamp: at,
    EventOccurredAt: at,
    EventType: "lw.coding_agent.span_facts_contributed",
    EventVersion: "2025-01-01",
    EventPayload: {
      sessionId: aggregateId,
      facts: Object.fromEntries(
        Array.from({ length: 24 }, (_, fact) => [
          `fact.${fact}`,
          `${index}-${fact}-${"v".repeat(24)}`,
        ]),
      ),
    },
    ProcessingTraceparent: "",
    // Spread over the key space, so every part holds keys on both sides of every page.
    IdempotencyKey: `key-${((index * 2_654_435_761) % 4_294_967_296).toString(16).padStart(8, "0")}`,
  };
}

/** Production's resolver shape over the real server, each read tagged so its log row is found. */
function repositoryTagging({
  tags = [],
  settings = {},
}: {
  tags?: string[];
  settings?: Record<string, number>;
} = {}): EventingClickHouseEventRepository {
  const resolveClient: EventingClickHouseClientResolver = async (tenant) => ({
    query: async (request) => {
      const tag = randomUUID();
      tags.push(tag);
      const { rows } = await clickhouse.query({
        tenantId: tenant,
        sql: request.query,
        params: request.query_params,
        settings: { ...settings, log_comment: tag },
      });
      return { json: async <Row>() => rows as Row[] };
    },
    insert: (request) =>
      clickhouse.insert({
        tenantId: tenant,
        table: request.table,
        rows: request.values,
        settings: request.clickhouse_settings,
      }),
  });
  return EventingClickHouseEventRepository.create({
    resolveClient,
    retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
  });
}

/** The highest memory any of the tagged reads took, from the server's own query log. */
async function peakMemoryOf(tags: string[]): Promise<number> {
  await driver.command({ tenantId, sql: "SYSTEM FLUSH LOGS" });
  const { rows } = await driver.execute<{ peak: string }>({
    tenantId,
    sql: `SELECT max(memory_usage) AS peak FROM system.query_log
          WHERE log_comment IN {tags:Array(String)} AND type = 'QueryFinish'`,
    params: { tags },
  });
  return Number(rows[0]?.peak);
}

interface Counted {
  count: number;
  LastEventOccurredAt: number;
}

/** An order-insensitive counting fold, its history read through the ClickHouse event store. */
function countingFoldOverEventLog({
  settings,
  tags,
}: {
  settings: Record<string, number>;
  tags: string[];
}) {
  const store = new UndeletableMemoryFoldStore<Counted>();
  const fold: FoldProjectionDefinition<Counted, Event> = {
    name: "eventCount",
    version: "2026-12-16",
    eventTypes: ["lw.coding_agent.span_facts_contributed"],
    LastEventOccurredAtKey: "LastEventOccurredAt",
    init: () => ({ count: 0, LastEventOccurredAt: 0 }),
    apply: (state, event) => ({
      count: state.count + 1,
      LastEventOccurredAt: Math.max(state.LastEventOccurredAt, event.occurredAt),
    }),
    store,
    options: { refoldOnOutOfOrder: false },
  };
  wireFoldEventLoaders({
    fold,
    log: {
      aggregateType: AGGREGATE_TYPE,
      eventStore: EventingClickHouseEventStore.create({
        repository: repositoryTagging({ settings, tags }),
        retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
      }),
    },
  });
  return { fold, store };
}

/** Stores an aggregate's history as `PARTS` inserts, then re-sends `resent` of its keys. */
async function storeHistory({
  aggregateId,
  events,
  resent = 0,
}: {
  aggregateId: string;
  events: number;
  resent?: number;
}): Promise<void> {
  const repository = repositoryTagging();
  const perPart = events / PARTS;
  for (let part = 0; part < PARTS; part++) {
    await repository.insertEventRecords(
      Array.from({ length: perPart }, (_, offset) =>
        recordOf({ aggregateId, index: part * perPart + offset }),
      ),
    );
  }
  if (resent === 0) return;
  await repository.insertEventRecords(
    Array.from({ length: resent }, (_, index) => recordOf({ aggregateId, index, copy: 1 })),
  );
}

/** The first page of an aggregate's history and the memory it took. */
async function firstPage({ aggregateId }: { aggregateId: string }) {
  const tags: string[] = [];
  const page = await repositoryTagging({ tags }).getEventRecordsUpToPaged({
    tenantId,
    aggregateType: AGGREGATE_TYPE,
    aggregateId,
    upToTimestamp: Number.MAX_SAFE_INTEGER,
    upToEventId: "~",
    after: undefined,
    limit: PAGE,
  });
  return { page, peakBytes: await peakMemoryOf(tags) };
}

function positionOf(record: EventRecord): EventLogPageCursor {
  return {
    idempotencyKey: record.IdempotencyKey,
    timestamp: Number(record.EventTimestamp),
    eventId: record.EventId,
  };
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-paged-history-memory",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  driver = clickHouseHttpDriver({ url: endpoint.url });
  clickhouse = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  // The event log as goose 00002 and 00032 shape it, with granules an eighth of the default so a
  // test-sized history spans many in each part, as a long one does at full size.
  await driver.command({
    tenantId,
    sql: `CREATE TABLE IF NOT EXISTS event_log (
        TenantId String CODEC(ZSTD(1)),
        IdempotencyKey String CODEC(ZSTD(1)),
        AggregateType LowCardinality(String),
        AggregateId String CODEC(ZSTD(1)),
        EventId String CODEC(ZSTD(1)),
        EventType LowCardinality(String),
        EventVersion LowCardinality(String),
        EventTimestamp UInt64 CODEC(Delta(8), ZSTD(1)),
        CreatedAt DateTime64(3) DEFAULT now64(3) CODEC(Delta(8), ZSTD(1)),
        EventPayload String CODEC(ZSTD(3)),
        ProcessingTraceparent String DEFAULT '' CODEC(ZSTD(1)),
        EventOccurredAt UInt64 DEFAULT 0 CODEC(Delta(8), ZSTD(1)),
        _retention_days UInt16 DEFAULT 308 CODEC(Delta(2), ZSTD(1)),
        INDEX idx_event_id EventId TYPE bloom_filter(0.001) GRANULARITY 1,
        INDEX idx_event_timestamp EventTimestamp TYPE minmax GRANULARITY 1,
        INDEX idx_tenant_aggregate_event_id (TenantId, AggregateType, AggregateId, EventId) TYPE bloom_filter(0.001) GRANULARITY 1
      )
      ENGINE = ReplacingMergeTree(EventTimestamp)
      PARTITION BY toYearWeek(toDateTime64(EventOccurredAt / 1000, 3))
      ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey)
      SETTINGS index_granularity = 1024`,
  });
  // Unmerged parts keep each history in its parts and the re-sent copies apart.
  await driver.command({ tenantId, sql: "SYSTEM STOP MERGES event_log" });
}, 180_000);

afterAll(async () => {
  if (driver === undefined) return;
  await driver.command({ tenantId, sql: "SYSTEM START MERGES event_log" });
  await clickhouse.command({
    tenantId,
    sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
    params: { tenantId },
  });
});

describe("a paged history read over the ClickHouse event log", () => {
  describe("when the aggregate's history grows fivefold over the same parts", () => {
    const short = `${tenantId}-short`;
    const long = `${tenantId}-long`;

    beforeAll(async () => {
      await storeHistory({ aggregateId: short, events: SHORT });
      await storeHistory({ aggregateId: long, events: LONG });
    }, 180_000);

    /** @scenario "A history page reads only its own events however long the history grows" */
    it("reads the first page in about the memory it took before", async () => {
      const before = await firstPage({ aggregateId: short });
      const after = await firstPage({ aggregateId: long });

      expect(before.page).toHaveLength(PAGE);
      expect(after.page).toHaveLength(PAGE);
      expect(before.peakBytes).toBeGreaterThan(0);
      expect(after.peakBytes).toBeGreaterThan(0);
      expect(after.peakBytes - before.peakBytes).toBeLessThan(16 * MIB);
    });
  });

  describe("when some of the aggregate's keys were stored twice", () => {
    const aggregateId = `${tenantId}-resent`;

    beforeAll(async () => {
      await storeHistory({ aggregateId, events: SHORT, resent: RESENT });
    }, 180_000);

    /** @scenario "A history page reads only its own events however long the history grows" */
    it("returns every stored copy once, in page order, across the pages", async () => {
      const repository = repositoryTagging();
      const read: EventRecord[] = [];
      let after: EventLogPageCursor | undefined;
      for (;;) {
        const page = await repository.getEventRecordsUpToPaged({
          tenantId,
          aggregateType: AGGREGATE_TYPE,
          aggregateId,
          upToTimestamp: Number.MAX_SAFE_INTEGER,
          upToEventId: "~",
          after,
          limit: PAGE,
        });
        read.push(...page);
        if (page.length < PAGE) break;
        after = positionOf(page.at(-1)!);
      }

      const stored = [
        ...Array.from({ length: SHORT }, (_, index) => recordOf({ aggregateId, index })),
        ...Array.from({ length: RESENT }, (_, index) => recordOf({ aggregateId, index, copy: 1 })),
      ].map(positionOf);
      expect(read.map(positionOf)).toEqual(stored.toSorted(compareEventLogPagePositions));
    });
  });

  describe("when an event is stored between the snapshots a page read takes", () => {
    const aggregateId = `${tenantId}-raced`;

    beforeAll(async () => {
      await storeHistory({ aggregateId, events: RACED });
    }, 180_000);

    /** @scenario "A history page stays whole while events are stored during its read" */
    it("still returns a whole page, so the walk does not end early", async () => {
      const reading = repositoryTagging({
        settings: { merge_tree_storage_snapshot_sleep_ms: SNAPSHOT_DELAY_MS },
      }).getEventRecordsUpToPaged({
        tenantId,
        aggregateType: AGGREGATE_TYPE,
        aggregateId,
        upToTimestamp: Number.MAX_SAFE_INTEGER,
        upToEventId: "~",
        after: undefined,
        limit: RACED_PAGE,
      });
      // Meant to land between a first and a second snapshot, under the lowest key there is.
      await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_DELAY_MS * 1.5));
      const raced = { ...recordOf({ aggregateId, index: RACED }), IdempotencyKey: "key-" };
      await repositoryTagging().insertEventRecords([raced]);

      const stored = Array.from({ length: RACED }, (_, index) => recordOf({ aggregateId, index }));
      const firstPageOf = (records: EventRecord[]) =>
        records.map(positionOf).toSorted(compareEventLogPagePositions).slice(0, RACED_PAGE);
      // A slow server may snapshot after the insert: the page then holds it, still whole.
      expect([firstPageOf(stored), firstPageOf([...stored, raced])]).toContainEqual(
        (await reading).map(positionOf),
      );
    }, 30_000);
  });

  describe("when a long aggregate is rebuilt for a missed hand-off under a per-query memory cap", () => {
    const aggregateId = `${tenantId}-rebuilt`;

    beforeAll(async () => {
      await storeHistory({ aggregateId, events: LONG });
    }, 180_000);

    /** @scenario "A long aggregate rebuilds under a per-query memory cap, and a retry ends the same" */
    it("folds every event once, and a second run stores the same state and applied set", async () => {
      const reads: string[] = [];
      const { fold, store } = countingFoldOverEventLog({
        settings: { max_memory_usage: REBUILD_CAP_BYTES },
        tags: reads,
      });
      const missed = recordToEvent<Event>(recordOf({ aggregateId, index: LONG - 1 }), aggregateId);
      const context = { tenantId: createTenantId(tenantId), aggregateId };
      const executor = new FoldProjectionExecutor();

      const first = await executor.rebuild(fold, missed, context);
      const second = await executor.rebuild(fold, missed, context);

      expect(first.count).toBe(LONG);
      expect(second).toEqual(first);
      const rows = store.versionsOf(context);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toEqual(rows[0]);
      // Read a page at a time, not in one read the cap happens to allow.
      expect(reads.length).toBeGreaterThanOrEqual((2 * LONG) / PAGE);
    }, 180_000);
  });
});
