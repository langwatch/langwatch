/** @vitest-environment node */

/**
 * Which idempotency keys the event log holds, on a real ClickHouse.
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clickHouseHttpDriver } from "../../__tests__/support/clickhouse-http-driver.ts";
import { EventLogKeys } from "../event-log-keys.ts";

const tenantId = `${randomUUID()}-event-log-keys`;
const otherTenantId = `${randomUUID()}-event-log-keys-other`;
const firstMs = nowInstant().epochMilliseconds;
const secondMs = firstMs + 8 * 24 * 60 * 60 * 1000;

let clickhouse: ClickHouseQueryClient;

function eventRow({
  tenant,
  aggregateType,
  key,
  occurredAt,
}: {
  tenant: string;
  aggregateType: string;
  key: string;
  occurredAt: number;
}) {
  return {
    TenantId: tenant,
    IdempotencyKey: key,
    AggregateType: aggregateType,
    AggregateId: "t1",
    EventId: randomUUID(),
    EventType: "lw.test.thing_happened",
    EventVersion: "2026-12-02",
    EventTimestamp: occurredAt,
    EventPayload: "{}",
    EventOccurredAt: occurredAt,
    _retention_days: 0,
  };
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-event-log-keys",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
  const driver = clickHouseHttpDriver({ url: endpoint.url });
  clickhouse = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  // The source as goose 00002 and 00032 shape it.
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
  const own = { tenant: tenantId, aggregateType: "trace" };
  await clickhouse.insert({
    tenantId,
    table: "event_log",
    rows: [
      eventRow({ ...own, key: "span-1", occurredAt: firstMs }),
      eventRow({ ...own, key: "span-1", occurredAt: secondMs }),
      eventRow({ ...own, key: "span-2", occurredAt: firstMs }),
      eventRow({ ...own, aggregateType: "session", key: "span-1", occurredAt: 1 }),
    ],
  });
  await clickhouse.insert({
    tenantId: otherTenantId,
    table: "event_log",
    rows: [
      eventRow({ tenant: otherTenantId, aggregateType: "trace", key: "span-3", occurredAt: 1 }),
    ],
  });
}, 120_000);

afterAll(async () => {
  if (clickhouse === undefined) return;
  for (const tenant of [tenantId, otherTenantId]) {
    await clickhouse.command({
      tenantId: tenant,
      table: "event_log",
      kind: "write",
      sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
      params: { tenantId: tenant },
      settings: { mutations_sync: 2 },
    });
  }
});

describe("EventLogKeys.findOccurredAts", () => {
  describe("when a key is stored twice and another is not there", () => {
    /** @scenario "The event log answers which idempotency keys it holds" */
    it("answers the stored key with both its times, of this tenant and type alone", async () => {
      const found = await EventLogKeys.create({ client: clickhouse }).findOccurredAts({
        tenantId,
        aggregateType: "trace",
        aggregateIds: ["t1"],
        idempotencyKeys: ["span-1", "span-3"],
      });

      expect([...found.keys()]).toEqual(["span-1"]);
      expect(found.get("span-1")?.toSorted((a, b) => a - b)).toEqual([firstMs, secondMs]);
    });
  });

  describe("when the keys are longer than ClickHouse takes in one query parameter", () => {
    /** @scenario "A question of many idempotency keys is asked in parts" */
    it("answers the stored keys, first and last asked", async () => {
      const others = Array.from({ length: 4_000 }, (_, n) => `${"a".repeat(60)}:${n}`);
      const found = await EventLogKeys.create({ client: clickhouse }).findOccurredAts({
        tenantId,
        aggregateType: "trace",
        aggregateIds: ["t1"],
        idempotencyKeys: ["span-1", ...others, "span-2"],
      });

      expect([...found.keys()].toSorted()).toEqual(["span-1", "span-2"]);
      expect(found.get("span-2")).toEqual([firstMs]);
    });
  });

  describe("when no key is asked", () => {
    it("asks the store nothing", async () => {
      const found = await EventLogKeys.create({ client: clickhouse }).findOccurredAts({
        tenantId,
        aggregateType: "trace",
        aggregateIds: [],
        idempotencyKeys: [],
      });

      expect(found.size).toBe(0);
    });
  });
});
