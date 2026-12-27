/** @vitest-environment node */

/**
 * Who first held an idempotency key, asked of a real ClickHouse event log from its keys alone.
 * Spec: packages/eventing/specs/map-projection.feature
 */
import { randomUUID } from "node:crypto";

import {
  ClickHouseQueryClient,
  type QueryRequest,
  TenantGuard,
} from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventRepository } from "../event-repository.clickhouse.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const tenantId = `${randomUUID()}-key-holders`;
const otherTenantId = `${randomUUID()}-key-holders`;

let clickhouse: ClickHouseQueryClient;
let repository: EventingClickHouseEventRepository;
let statements: QueryRequest[] = [];

function rowOf({
  eventId,
  idempotencyKey,
  acceptedAt,
  aggregateId = "eval-1",
  occurredAt = acceptedAt,
  tenant = tenantId,
}: {
  eventId: string;
  idempotencyKey: string;
  acceptedAt: number;
  aggregateId?: string;
  occurredAt?: number;
  tenant?: string;
}) {
  return {
    TenantId: tenant,
    AggregateType: "evaluation",
    AggregateId: aggregateId,
    EventId: eventId,
    EventTimestamp: acceptedAt,
    EventOccurredAt: occurredAt,
    EventType: "lw.evaluation.reported",
    EventVersion: "2026-12-05",
    EventPayload: "{}",
    IdempotencyKey: idempotencyKey,
  };
}

/** Each row in a part of its own; merges are stopped, so the copies of one key are all read. */
async function store(rows: readonly ReturnType<typeof rowOf>[]): Promise<void> {
  for (const row of rows) {
    await clickhouse.insert({ tenantId: row.TenantId, table: "event_log", rows: [row] });
  }
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-event-log-key-holders",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  const driver = clickHouseHttpDriver({
    url: endpoint.url,
    onExecute: (request) => statements.push(request),
  });
  clickhouse = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  // The event log as goose 00002 and 00032 shape it.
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
  await driver.command({ tenantId, sql: "SYSTEM STOP MERGES event_log" });
  repository = EventingClickHouseEventRepository.create({
    resolveClient: async (tenant) => ({
      query: async ({ query, query_params }) => {
        const { rows } = await clickhouse.query({
          tenantId: tenant,
          sql: query,
          params: query_params,
          table: "event_log",
        });
        return { json: async <Row>() => rows as Row[] };
      },
      insert: async () => {},
    }),
    retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
  });
  await store([
    rowOf({ eventId: "copy", idempotencyKey: "key-1", acceptedAt: NOW - 1_000 }),
    rowOf({ eventId: "first", idempotencyKey: "key-1", acceptedAt: NOW - 5_000 }),
    rowOf({ eventId: "b", idempotencyKey: "same-ms", acceptedAt: NOW - 3_000 }),
    rowOf({ eventId: "a", idempotencyKey: "same-ms", acceptedAt: NOW - 3_000 }),
    rowOf({ eventId: "second", idempotencyKey: "key-1", acceptedAt: NOW, aggregateId: "eval-2" }),
    rowOf({ eventId: "old", idempotencyKey: "key-old", acceptedAt: NOW - 90 * DAY_MS }),
    rowOf({
      eventId: "undated",
      idempotencyKey: "key-undated",
      acceptedAt: NOW - 90 * DAY_MS,
      occurredAt: 0,
    }),
    rowOf({ eventId: "foreign", idempotencyKey: "key-1", acceptedAt: 1, tenant: otherTenantId }),
  ]);
}, 120_000);

afterAll(async () => {
  await clickhouse?.command({
    tenantId,
    sql: "SYSTEM START MERGES event_log",
    // Names a table and no tenant's rows.
    SKIP_TENANT_CHECK: true,
  });
  for (const tenant of [tenantId, otherTenantId]) {
    await clickhouse?.command({
      tenantId: tenant,
      sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
      params: { tenantId: tenant },
    });
  }
});

describe("the ClickHouse event log's first key holders", () => {
  /** @scenario "The log answers the first event it accepted under each key" */
  it("answers each key's earliest event, one statement and no payload", async () => {
    statements = [];

    const holders = await repository.findFirstKeyHolders({
      tenantId,
      aggregateType: "evaluation",
      keys: [
        { aggregateId: "eval-1", idempotencyKey: "key-1" },
        { aggregateId: "eval-1", idempotencyKey: "same-ms" },
        { aggregateId: "eval-2", idempotencyKey: "key-1" },
        { aggregateId: "eval-1", idempotencyKey: "absent" },
      ],
    });

    expect(
      Object.fromEntries(
        holders.map((holder) => [
          `${holder.aggregateId}/${holder.idempotencyKey}`,
          [holder.eventId, holder.eventTimestamp],
        ]),
      ),
    ).toEqual({
      "eval-1/key-1": ["first", NOW - 5_000],
      "eval-1/same-ms": ["a", NOW - 3_000],
      "eval-2/key-1": ["second", NOW],
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]?.sql).not.toContain("EventPayload");
  });

  it("answers only the pairs asked for, not a key asked of another aggregate", async () => {
    const holders = await repository.findFirstKeyHolders({
      tenantId,
      aggregateType: "evaluation",
      keys: [
        { aggregateId: "eval-1", idempotencyKey: "same-ms" },
        { aggregateId: "eval-2", idempotencyKey: "key-1" },
      ],
    });

    expect(holders.map(({ eventId }) => eventId).toSorted()).toEqual(["a", "second"]);
  });

  it("leaves out events before the lower bound, and keeps those with no occurred time", async () => {
    const holders = await repository.findFirstKeyHolders({
      tenantId,
      aggregateType: "evaluation",
      keys: [
        { aggregateId: "eval-1", idempotencyKey: "key-old" },
        { aggregateId: "eval-1", idempotencyKey: "key-undated" },
      ],
      occurredAtFromMs: NOW - 45 * DAY_MS,
    });

    expect(holders.map(({ eventId }) => eventId)).toEqual(["undated"]);
  });
});
