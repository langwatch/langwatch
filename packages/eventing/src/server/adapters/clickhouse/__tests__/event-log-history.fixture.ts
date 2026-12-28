/**
 * A long aggregate history in a real ClickHouse event log for the suites that page through it:
 * the table, span-sized events, and reads tagged so their memory is found in the query log.
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";

import type { EventLogPageCursor } from "../../../../stores/event-log-page-order.ts";
import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import type { EventingClickHouseClientResolver } from "../../../clickhouse-client-resolver.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventRepository } from "../event-repository.clickhouse.ts";

export const AGGREGATE_TYPE = "coding_agent_session";
export const EVENT_TYPE = "lw.coding_agent.span_facts_contributed";
export const PAGE = 1_000;
/** Each aggregate's history lands in this many parts, so only its length differs. */
export const PARTS = 8;
export const MIB = 1024 * 1024;
const BASE_MS = Date.UTC(2026, 10, 2);

export type EventLogHistory = Awaited<ReturnType<typeof startEventLogHistory>>;

/** One database of the suite's own holding the event log, its merges stopped. */
export async function startEventLogHistory({
  suite,
  tenantId,
}: {
  suite: string;
  tenantId: string;
}) {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite,
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  const driver = clickHouseHttpDriver({ url: endpoint.url });
  const clickhouse = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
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
      EventType: EVENT_TYPE,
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

  return {
    recordOf,
    repositoryTagging,

    /** The highest memory any of the tagged reads took, from the server's own query log. */
    async peakMemoryOf(tags: string[]): Promise<number> {
      await driver.command({ tenantId, sql: "SYSTEM FLUSH LOGS" });
      const { rows } = await driver.execute<{ peak: string }>({
        tenantId,
        sql: `SELECT max(memory_usage) AS peak FROM system.query_log
              WHERE log_comment IN {tags:Array(String)} AND type = 'QueryFinish'`,
        params: { tags },
      });
      return Number(rows[0]?.peak);
    },

    /** Stores an aggregate's history as `PARTS` inserts, then re-sends `resent` of its keys. */
    async storeHistory({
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
    },

    /** Merges back on and the suite's rows gone. */
    async stop(): Promise<void> {
      await driver.command({ tenantId, sql: "SYSTEM START MERGES event_log" });
      await clickhouse.command({
        tenantId,
        sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
        params: { tenantId },
      });
    },
  };
}

export function positionOf(record: EventRecord): EventLogPageCursor {
  return {
    idempotencyKey: record.IdempotencyKey,
    timestamp: Number(record.EventTimestamp),
    eventId: record.EventId,
  };
}
