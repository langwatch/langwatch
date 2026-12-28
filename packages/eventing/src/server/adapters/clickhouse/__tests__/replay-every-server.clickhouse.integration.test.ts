/** @vitest-environment node */

/**
 * A replay over every tenant on two real databases: the shared one and a placement's.
 * Spec: packages/eventing/specs/projection-replay.feature
 */
import { randomUUID } from "node:crypto";

import { ClickHouseQueryClient, TenantGuard } from "@langwatch/clickhouse-client";
import {
  routedTestQueryClient,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clickHouseHttpDriver } from "../../../__tests__/support/clickhouse-http-driver.ts";
import { EventingClickHouseReplayEventSource } from "../replay-event-source.clickhouse.ts";

const PLACEMENT = "placement_test";
const RUN = randomUUID();
const sharedTenant = `${RUN}-replay-shared`;
const placedTenant = `${RUN}-replay-placed`;
/** On the shared server too, with an aggregate named as one of the other tenant there. */
const twinTenant = `${RUN}-replay-twin`;
/** Types of this run alone, so rows another run left in the databases are never counted. */
const STARTED = `lw.test.${RUN}.started`;
const ENDED = `lw.test.${RUN}.ended`;
const TWIN = `lw.test.${RUN}.twin`;
const LISTING = { eventTypes: [STARTED, ENDED], sinceMs: 0 };

const databases: ClickHouseQueryClient[] = [];
let closeRouted: (() => Promise<void>) | undefined;
let source: EventingClickHouseReplayEventSource;

/** A client of one database, holding the event log as goose 00002 and 00032 shape it. */
async function eventLogIn(url: string): Promise<ClickHouseQueryClient> {
  const driver = clickHouseHttpDriver({ url });
  const client = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
  await driver.command({
    tenantId: sharedTenant,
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
  databases.push(client);
  return client;
}

async function store({
  database,
  tenantId,
  events,
}: {
  database: ClickHouseQueryClient;
  tenantId: string;
  events: readonly { aggregateId: string; eventType: string }[];
}) {
  await database.insert({
    tenantId,
    table: "event_log",
    rows: events.map(({ aggregateId, eventType }, index) => ({
      TenantId: tenantId,
      IdempotencyKey: `${aggregateId}:${eventType}`,
      AggregateType: "thing",
      AggregateId: aggregateId,
      EventId: `${aggregateId}:${eventType}`,
      EventType: eventType,
      EventVersion: "2026-12-27",
      EventTimestamp: 1_700_000_000_000 + index,
      EventPayload: "{}",
      EventOccurredAt: 1_700_000_000_000 + index,
      _retention_days: 0,
    })),
  });
}

beforeAll(async () => {
  const [sharedEndpoint, placementEndpoint] = await startTestClickHouseEndpoints({
    suite: "eventing-replay-every-server",
    names: ["shared", "placement"],
    environment: process.env,
  });
  if (!sharedEndpoint || !placementEndpoint) {
    throw new Error("The suite needs two ClickHouse endpoints");
  }
  const shared = await eventLogIn(sharedEndpoint.url);
  const placement = await eventLogIn(placementEndpoint.url);
  await store({
    database: shared,
    tenantId: sharedTenant,
    events: [{ aggregateId: "only-shared", eventType: STARTED }],
  });
  await store({
    database: shared,
    tenantId: sharedTenant,
    events: [{ aggregateId: "twin", eventType: TWIN }],
  });
  await store({
    database: shared,
    tenantId: twinTenant,
    events: [
      { aggregateId: "older", eventType: TWIN },
      { aggregateId: "twin", eventType: TWIN },
    ],
  });
  // An organization that moved: a copy of its first event stays on the shared server.
  await store({
    database: shared,
    tenantId: placedTenant,
    events: [{ aggregateId: "moved", eventType: STARTED }],
  });
  await store({
    database: placement,
    tenantId: placedTenant,
    events: [
      { aggregateId: "moved", eventType: STARTED },
      { aggregateId: "moved", eventType: ENDED },
      { aggregateId: "only-placed", eventType: STARTED },
    ],
  });
  const routed = routedTestQueryClient({
    sharedUrl: sharedEndpoint.url,
    privateUrls: { [PLACEMENT]: placementEndpoint.url },
    directory: {
      organizationForTenant: async (tenantId) =>
        tenantId === placedTenant ? "org-placed" : "org-shared",
      recordedPrivateDataplaneOf: async (organizationId) => ({
        clickhouseLabel: organizationId === "org-placed" ? PLACEMENT : null,
        s3Label: null,
      }),
    },
  });
  closeRouted = routed.close;
  source = new EventingClickHouseReplayEventSource({
    clickhouse: routed.client,
    lean: (event) => event,
  });
}, 120_000);

afterAll(async () => {
  await closeRouted?.();
  for (const database of databases) {
    for (const tenantId of [sharedTenant, placedTenant, twinTenant]) {
      await database.command({
        tenantId,
        sql: "ALTER TABLE event_log DELETE WHERE TenantId = {tenantId:String}",
        params: { tenantId },
      });
    }
  }
});

describe("given tenants with events on the shared server and on a placement's database", () => {
  describe("when a replay asks for every tenant", () => {
    /** @scenario "A replay across every tenant finds the tenants of a placement's database" */
    it("lists the tenants, aggregates and events of both", async () => {
      expect(await source.discoverTenants(LISTING)).toEqual([placedTenant, sharedTenant]);
      expect(await source.countEventsForAggregates(LISTING)).toBe(4);

      const found = await source.discoverAffectedAggregates(LISTING);
      const typesByAggregate = Object.fromEntries(
        found.map(({ tenantId, aggregateId, eventTypes }) => [
          `${tenantId}/${aggregateId}`,
          eventTypes.toSorted(),
        ]),
      );
      expect(found).toHaveLength(3);
      expect(typesByAggregate).toEqual({
        [`${sharedTenant}/only-shared`]: [STARTED],
        [`${placedTenant}/only-placed`]: [STARTED],
        [`${placedTenant}/moved`]: [ENDED, STARTED],
      });
    });

    it("counts the whole history of an aggregate that only its later events make affected", async () => {
      const sinceEnded = { ...LISTING, sinceMs: 1_700_000_000_001 };

      expect(await source.countEventsForAggregates(sinceEnded)).toBe(3);
    });

    /** @scenario "A replay counts no event of another tenant's aggregate of the same name" */
    it("counts an affected aggregate for its own tenant alone", async () => {
      const sinceTwin = { eventTypes: [TWIN], sinceMs: 1_700_000_000_001 };

      expect(await source.countEventsForAggregates(sinceTwin)).toBe(1);
    });
  });
});
