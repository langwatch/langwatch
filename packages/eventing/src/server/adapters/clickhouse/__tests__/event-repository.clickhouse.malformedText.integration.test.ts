/** @vitest-environment node */

/**
 * An event whose text holds a lone surrogate, appended to a real ClickHouse event log: the
 * insert is kept, so one malformed character cannot fail its job until the group blocks.
 * Spec: packages/eventing/specs/eventing-framework.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import type { EventingClickHouseClientResolver } from "../../../clickhouse-client-resolver.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventRepository } from "../event-repository.clickhouse.ts";

const tenantId = `${randomUUID()}-malformed-text`;
// A high surrogate with no low surrogate after it.
const LONE_SURROGATE = "\ud800";

let clickhouse: ClickHouseQueryClient;

function recordOf({ aggregateId, payload }: { aggregateId: string; payload: unknown }) {
  return {
    TenantId: tenantId,
    AggregateType: "thing",
    AggregateId: aggregateId,
    EventId: `${aggregateId}-event`,
    EventTimestamp: 1_700_000_000_000,
    EventOccurredAt: 1_700_000_000_000,
    EventType: "lw.test.thing_happened",
    EventVersion: "2026-12-05",
    EventPayload: payload,
    ProcessingTraceparent: "",
    IdempotencyKey: `${aggregateId}-key`,
  } satisfies EventRecord;
}

/** The repository over the real server, its inserts carried as production's resolver does. */
function repository(): EventingClickHouseEventRepository {
  const resolveClient: EventingClickHouseClientResolver = async (tenant) => ({
    query: async () => ({ json: async () => [] }),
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

async function storedAggregateCount(): Promise<number> {
  const { rows } = await clickhouse.query<{ stored: string | number }>({
    tenantId,
    sql: "SELECT count() AS stored FROM event_log WHERE TenantId = {tenantId:String}",
    params: { tenantId },
  });
  return Number(rows[0]?.stored);
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-event-log-malformed-text",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  const driver = clickHouseHttpDriver({ url: endpoint.url });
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
}, 120_000);

afterAll(async () => {
  if (clickhouse === undefined) return;
  await clickhouse.command({
    tenantId,
    sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
    params: { tenantId },
  });
});

describe("the ClickHouse event log", () => {
  describe("when an event's aggregate id and payload hold a lone surrogate", () => {
    /** @scenario "An event carrying a lone surrogate is stored rather than failing its job" */
    it("keeps the insert instead of refusing it", async () => {
      await repository().insertEventRecords([
        recordOf({
          aggregateId: `install-${LONE_SURROGATE}`,
          payload: { instanceId: `install-${LONE_SURROGATE}` },
        }),
      ]);

      expect(await storedAggregateCount()).toBe(1);
    });
  });
});
