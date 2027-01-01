/** @vitest-environment node */

/**
 * A GDPR erase of one trace's events on a real ClickHouse (ADR-217): only the events whose
 * payload names the trace go; the aggregate's other events, other aggregates and tenants stay.
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clickHouseHttpDriver } from "../../__tests__/support/clickhouse-http-driver.ts";
import { EventingClickHouseEventRepository } from "../../adapters/clickhouse/event-repository.clickhouse.ts";
import { EventLogErasure } from "../event-log-erasure.ts";

const tenantId = `${randomUUID()}-event-log-erasure`;
const otherTenantId = `${randomUUID()}-event-log-erasure-other`;
const todayMs = nowInstant().epochMilliseconds;

let clickhouse: ClickHouseQueryClient;
let erasure: EventLogErasure;

function eventRow({
  tenant,
  aggregateType,
  aggregateId,
  index,
  payload,
}: {
  tenant: string;
  aggregateType: string;
  aggregateId: string;
  index: number;
  payload: unknown;
}) {
  const eventId = `${aggregateId}-${index}`;
  return {
    TenantId: tenant,
    IdempotencyKey: eventId,
    AggregateType: aggregateType,
    AggregateId: aggregateId,
    EventId: eventId,
    EventType: "lw.test.thing_happened",
    EventVersion: "2026-12-02",
    EventTimestamp: todayMs + index,
    EventPayload: JSON.stringify(payload),
    EventOccurredAt: todayMs - index,
    _retention_days: 0,
  };
}

async function eventIds({ tenant }: { tenant: string }): Promise<string[]> {
  const { rows } = await clickhouse.query<{ EventId: string }>({
    tenantId: tenant,
    table: "event_log",
    kind: "read",
    sql: "SELECT EventId FROM event_log WHERE TenantId = {tenantId:String} ORDER BY EventId",
    params: { tenantId: tenant },
  });
  return rows.map((row) => row.EventId);
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-event-log-erasure",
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
  erasure = EventLogErasure.create({ client: clickhouse });

  const session = (index: number, payload: unknown) =>
    eventRow({ tenant: tenantId, aggregateType: "session", aggregateId: "s1", index, payload });
  await clickhouse.insert({
    tenantId,
    table: "event_log",
    rows: [
      session(1, { traceId: "erased-trace", text: "secret" }),
      session(2, { traceId: "kept-trace", text: "fine" }),
      session(3, { series: "tokens" }),
      session(4, { row: { traceId: "erased-trace" } }),
      eventRow({
        tenant: tenantId,
        aggregateType: "run",
        aggregateId: "s1",
        index: 5,
        payload: { traceId: "erased-trace" },
      }),
      eventRow({
        tenant: tenantId,
        aggregateType: "session",
        aggregateId: "s2",
        index: 6,
        payload: { traceId: "erased-trace" },
      }),
    ],
  });
  await clickhouse.insert({
    tenantId: otherTenantId,
    table: "event_log",
    rows: [
      eventRow({
        tenant: otherTenantId,
        aggregateType: "session",
        aggregateId: "s1",
        index: 1,
        payload: { traceId: "erased-trace" },
      }),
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

describe("EventLogErasure.eraseEventsOfTraces", () => {
  describe("when a named aggregate holds events of the erased trace and of others", () => {
    /** @scenario "The event-log trace erasure deletes only the matching events on ClickHouse" */
    it("deletes only the events naming the trace at the path, and is idempotent", async () => {
      expect(await eventIds({ tenant: tenantId })).toEqual([
        "s1-1",
        "s1-2",
        "s1-3",
        "s1-4",
        "s1-5",
        "s2-6",
      ]);

      const erase = () =>
        erasure.eraseEventsOfTraces({
          tenantId,
          aggregateType: "session",
          aggregateIds: ["s1"],
          traceIdPath: ["traceId"],
          traceIds: ["erased-trace"],
        });
      expect(await erase()).toEqual(["event_log"]);
      await erase();

      // s1-4 names the trace at another path, s1-5 is another type, s2-6 another aggregate.
      expect(await eventIds({ tenant: tenantId })).toEqual([
        "s1-2",
        "s1-3",
        "s1-4",
        "s1-5",
        "s2-6",
      ]);
      expect(await eventIds({ tenant: otherTenantId })).toEqual(["s1-1"]);
    });
  });

  describe("when the trace id sits under a nested path", () => {
    it("follows every key of the path", async () => {
      await erasure.eraseEventsOfTraces({
        tenantId,
        aggregateType: "session",
        aggregateIds: ["s1"],
        traceIdPath: ["row", "traceId"],
        traceIds: ["erased-trace"],
      });

      expect(await eventIds({ tenant: tenantId })).toEqual(["s1-2", "s1-3", "s1-5", "s2-6"]);
    });
  });

  describe("when the path is empty", () => {
    it("refuses the erase", async () => {
      await expect(
        erasure.eraseEventsOfTraces({
          tenantId,
          aggregateType: "session",
          aggregateIds: ["s1"],
          traceIdPath: [],
          traceIds: ["erased-trace"],
        }),
      ).rejects.toThrow(/payload path/);
    });
  });
});

describe("reading an aggregate's history while the server still runs its erase", () => {
  /** @scenario "A rebuild leaves out events whose delete the server has not finished" */
  it("leaves the erased events out only when asked to apply the delete", async () => {
    const tenant = `${randomUUID()}-event-log-erasure-running`;
    const history = { tenantId: tenant, aggregateType: "session", aggregateId: "s1" };
    const events = EventingClickHouseEventRepository.createForEventReads({
      resolveClient: async () => ({
        query: async ({ query, query_params, SKIP_COLD_SCAN_CHECK }) => ({
          json: async <Row>() =>
            (
              await clickhouse.query<Row>({
                tenantId: tenant,
                sql: query,
                params: query_params,
                SKIP_COLD_SCAN_CHECK,
              })
            ).rows,
        }),
        insert: async () => undefined,
      }),
    });
    const read = async (request: { shouldApplyDeletes?: boolean }) =>
      (await events.getEventRecords({ ...history, ...request })).map(({ EventId }) => EventId);
    await clickhouse.insert({
      tenantId: tenant,
      table: "event_log",
      rows: ["erased-trace", "kept-trace"].map((traceId, index) =>
        eventRow({
          tenant,
          aggregateType: "session",
          aggregateId: "s1",
          index,
          payload: { traceId },
        }),
      ),
    });
    const merges = (state: "START" | "STOP") =>
      clickhouse.command({
        tenantId: tenant,
        table: "event_log",
        kind: "write",
        sql: `SYSTEM ${state} MERGES event_log`,
        // Holds every mutation of this suite's own table, whoever's rows it names.
        SKIP_TENANT_CHECK: true,
      });

    await merges("STOP");
    try {
      await clickhouse.command({
        tenantId: tenant,
        table: "event_log",
        kind: "write",
        sql:
          "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String} " +
          "AND JSONExtractString(EventPayload, 'traceId') IN {traceIds:Array(String)}",
        params: { tenantId: tenant, traceIds: ["erased-trace"] },
        settings: { mutations_sync: 0 },
      });

      expect(await read({})).toEqual(["s1-0", "s1-1"]);
      expect(await read({ shouldApplyDeletes: true })).toEqual(["s1-1"]);
    } finally {
      await merges("START");
    }
  });
});

describe("EventLogErasure.eraseEvents", () => {
  describe("when event ids of one aggregate are named", () => {
    /** @scenario "The event-log erasure by event id deletes only those events on ClickHouse" */
    it("deletes that aggregate's named events alone", async () => {
      await erasure.eraseEvents({
        tenantId,
        aggregateType: "session",
        aggregateIds: ["s1"],
        eventIds: ["s1-2", "s1-5", "s2-6"],
      });

      // s1-5 is another type and s2-6 another aggregate, so naming them deletes neither.
      expect(await eventIds({ tenant: tenantId })).toEqual(["s1-3", "s1-5", "s2-6"]);
    });
  });
});
