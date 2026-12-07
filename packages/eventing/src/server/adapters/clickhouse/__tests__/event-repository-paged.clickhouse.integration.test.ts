/** @vitest-environment node */

/**
 * The paged history read on a real ClickHouse: pages walk the event log's sort key with every
 * event once, and the payload columns are read lazily, only for the rows of each page.
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { randomUUID } from "node:crypto";

import {
  ClickHouseQueryClient,
  type QueryRequest,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import type { EventingClickHouseClientResolver } from "../../../clickhouse-client-resolver.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventRepository } from "../event-repository.clickhouse.ts";

const tenantId = `${randomUUID()}-event-log-paged`;
const todayMs = nowInstant().epochMilliseconds;
const PARTS = 5;
const EVENTS_PER_PART = 60;
const PAGE = 25;
const PAYLOAD = "x".repeat(4096);

let statements: QueryRequest[] = [];
let clickhouse: ClickHouseQueryClient;
let driver: ReturnType<typeof clickHouseHttpDriver>;

/** Keys interleave across the inserts, so every part holds keys from the whole range. */
function eventRow({ aggregateId, index }: { aggregateId: string; index: number }) {
  const key = `key-${String((index * 7919) % (PARTS * EVENTS_PER_PART)).padStart(4, "0")}`;
  return {
    TenantId: tenantId,
    IdempotencyKey: key,
    AggregateType: "thing",
    AggregateId: aggregateId,
    EventId: `${aggregateId}-${key}`,
    EventType: "lw.test.thing_happened",
    EventVersion: "2026-10-11",
    EventTimestamp: todayMs - 60_000 + index,
    EventPayload: JSON.stringify({ blob: PAYLOAD }),
    EventOccurredAt: todayMs - 60_000 + index,
    _retention_days: 0,
  };
}

/** The eventing client over the routed member, forwarding each read's own settings. */
const resolveClient: EventingClickHouseClientResolver = async (tenant) => ({
  query: async (request) => ({
    json: async <Row>() =>
      (
        await clickhouse.query<Row>({
          tenantId: tenant,
          sql: request.query,
          ...(request.query_params === undefined ? {} : { params: request.query_params }),
          ...(request.SKIP_COLD_SCAN_CHECK === true ? { SKIP_COLD_SCAN_CHECK: true } : {}),
          ...(request.clickhouse_settings === undefined
            ? {}
            : { settings: request.clickhouse_settings }),
        })
      ).rows,
  }),
  insert: async () => undefined,
});

/** Runs a captured statement again under a log comment and returns its read bytes. */
async function readBytesOf(request: QueryRequest): Promise<number> {
  const comment = randomUUID();
  await driver.execute({ ...request, settings: { ...request.settings, log_comment: comment } });
  await driver.command({ tenantId, sql: "SYSTEM FLUSH LOGS" });
  const [row] = (
    await driver.execute<{ read_bytes: string }>({
      tenantId,
      sql:
        "SELECT read_bytes FROM system.query_log WHERE log_comment = {comment:String} " +
        "AND type = 'QueryFinish' ORDER BY event_time_microseconds DESC LIMIT 1",
      params: { comment },
    })
  ).rows;
  return Number(row?.read_bytes);
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-event-log-paged-read",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  driver = clickHouseHttpDriver({
    url: endpoint.url,
    onExecute: (request) => statements.push(request),
  });
  clickhouse = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  // The table as goose 00002 and 00032 shape it.
  await driver.command({
    tenantId,
    sql:
      "CREATE TABLE IF NOT EXISTS event_log (TenantId String, IdempotencyKey String, " +
      "AggregateType LowCardinality(String), AggregateId String, EventId String, " +
      "EventType LowCardinality(String), EventVersion LowCardinality(String), " +
      "EventTimestamp UInt64, EventPayload String, ProcessingTraceparent String DEFAULT '', " +
      "EventOccurredAt UInt64 DEFAULT 0, _retention_days UInt16 DEFAULT 308) " +
      "ENGINE = ReplacingMergeTree(EventTimestamp) " +
      "PARTITION BY toYearWeek(toDateTime64(EventOccurredAt / 1000, 3)) " +
      "ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey)",
  });
  // One insert per part, so the read merges several part streams.
  for (let part = 0; part < PARTS; part++) {
    const indexes = Array.from({ length: EVENTS_PER_PART }, (_, at) => part * EVENTS_PER_PART + at);
    await clickhouse.insert({
      tenantId,
      table: "event_log",
      rows: [
        ...indexes.map((index) => eventRow({ aggregateId: "big", index })),
        eventRow({ aggregateId: "!decoy", index: part }),
        eventRow({ aggregateId: "~decoy", index: part }),
      ],
    });
  }
}, 120_000);

beforeEach(() => {
  statements = [];
});

afterAll(async () => {
  if (clickhouse === undefined) return;
  await clickhouse.command({
    tenantId,
    sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
    params: { tenantId },
  });
});

describe("the paged history read", () => {
  const repository = () =>
    EventingClickHouseEventRepository.create({
      resolveClient,
      retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
    });
  const upTo = {
    tenantId,
    aggregateType: "thing",
    aggregateId: "big",
    upToTimestamp: todayMs,
    upToEventId: "~",
    occurredAtFromMs: todayMs - 86_400_000,
  };

  describe("given an aggregate spread over several parts with heavy payloads", () => {
    it("returns every event once, in key order, a page at a time", async () => {
      const read: EventRecord[] = [];
      let after: { idempotencyKey: string; timestamp: number; eventId: string } | undefined;
      for (let pages = 0; pages < 100; pages++) {
        const page = await repository().getEventRecordsUpToPaged({ ...upTo, after, limit: PAGE });
        read.push(...page);
        const last = page.at(-1);
        if (last === undefined || page.length < PAGE) break;
        after = {
          idempotencyKey: last.IdempotencyKey,
          timestamp: last.EventTimestamp,
          eventId: last.EventId,
        };
      }

      const keys = read.map((record) => record.IdempotencyKey);
      expect(keys).toHaveLength(PARTS * EVENTS_PER_PART);
      expect(new Set(keys).size).toBe(PARTS * EVENTS_PER_PART);
      expect(keys).toEqual(keys.toSorted());
      expect(read.every((record) => record.AggregateId === "big")).toBe(true);
    });

    /** @scenario "A paged history read sorts on its keys and reads payloads for its page alone" */
    it("plans the payload columns as a lazy read and reads fewer bytes than an eager page", async () => {
      await repository().getEventRecordsUpToPaged({ ...upTo, after: undefined, limit: PAGE });
      const page = statements.find((statement) =>
        statement.sql.includes("ORDER BY IdempotencyKey"),
      );
      if (page === undefined) throw new Error("the read sent no paged statement");
      const eager = { ...page, settings: { query_plan_optimize_lazy_materialization: 0 } };

      const plan = await driver.execute<{ explain: string }>({
        ...page,
        sql: `EXPLAIN PLAN ${page.sql}`,
      });
      expect(plan.rows.map((row) => row.explain).join("\n")).toContain("LazilyReadFromMergeTree");
      expect(await readBytesOf(page)).toBeLessThan(await readBytesOf(eager));
    });
  });
});
