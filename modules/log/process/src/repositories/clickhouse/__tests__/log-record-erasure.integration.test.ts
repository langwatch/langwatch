/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Log's part of a GDPR erasure (ADR-217) over the migrated ClickHouse: an erased trace's log
 * records and their events go; a kept trace's and another project's stay.
 */
import { createHash, randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { PipelineEventStore } from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LogTraceErasureService } from "../../../services/log-trace-erasure.service.ts";
import { ClickHouseCanonicalLogRecordAppendRepository } from "../clickhouse.canonical-log-record-append.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const project = `test-log-erasure-${tag}`;
const otherProject = `test-log-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let clickHouse: ClickHouseClient;
let repository: ClickHouseCanonicalLogRecordAppendRepository;
let service: LogTraceErasureService;
const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 30 });
type VendorClient = ReturnType<typeof vendorQueryClient>;

interface Seeded {
  tenantId: string;
  traceId: string;
}

const recordIdOf = ({ tenantId, traceId }: Seeded): string =>
  createHash("sha256").update(`${tenantId}:${traceId}`).digest("hex");

const record = (seeded: Seeded) => ({
  TenantId: seeded.tenantId,
  RecordId: recordIdOf(seeded),
  WireTraceId: seeded.traceId,
  CorrelationTraceId: seeded.traceId,
  TimeUnixMs: new Date().toISOString(),
  BodyText: "personal data",
  DedupVersion: "1",
});

const event = (seeded: Seeded) => ({
  TenantId: seeded.tenantId,
  IdempotencyKey: recordIdOf(seeded),
  AggregateType: "log",
  AggregateId: recordIdOf(seeded),
  EventId: `${recordIdOf(seeded)}:event`,
  EventType: "lw.log.canonical_log_record_received",
  EventVersion: "1",
  EventTimestamp: Date.now(),
  // A zero occurrence would sit past its retention TTL, which the erase's mutation applies.
  EventOccurredAt: Date.now(),
  EventPayload: JSON.stringify({ body: "personal data" }),
});

async function countOf({
  table,
  where,
  params,
}: {
  table: string;
  where: string;
  params: Record<string, string>;
}): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM ${table} WHERE ${where}`,
    query_params: params,
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

const recordsOf = ({ tenantId, traceId }: Seeded) =>
  countOf({
    table: "log_records",
    where: "TenantId = {tenantId:String} AND CorrelationTraceId = {traceId:String}",
    params: { tenantId, traceId },
  });

const eventsOf = (seeded: Seeded) =>
  countOf({
    table: "event_log",
    where: "TenantId = {tenantId:String} AND AggregateId = {aggregateId:String}",
    params: { tenantId: seeded.tenantId, aggregateId: recordIdOf(seeded) },
  });

async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [provisioned] = await startTestClickHouseEndpoints({
    suite: "analytics-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");
  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: provisioned.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: provisioned.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

/** The erasure service over these rows and the log_processing pipeline's own event store. */
function erasureService({ client }: { client: VendorClient }): LogTraceErasureService {
  const eventStore = EventingClickHouseEventStore.create({
    repository: EventingClickHouseEventRepository.create({
      resolveClient: async () => {
        throw new Error("the erase deletes through its routed client only");
      },
      retention,
      erasureClient: client,
    }),
    retention,
  });
  const ownEvents = PipelineEventStore.create({
    pipeline: "log_processing",
    log: () => eventStore,
  });
  ownEvents.bindTo({ aggregate: { type: "log" } });
  const sender = {
    send: async () => {},
    sendBatch: async () => {},
    close: async () => {},
    waitUntilReady: async () => {},
  };
  const created = LogTraceErasureService.create({ rows: repository });
  created.connect({ recordTraceRowsErased: sender, recordTraceRowsEraseFailed: sender });
  created.bindRecordEvents(ownEvents);
  return created;
}

const eraseTrace = () =>
  service.eraseMarkedTraces({
    marked: {
      requestId: `request-${tag}`,
      organizationId: "org-1",
      projectId: project,
      requestedByUserId: "user-1",
      traceIds: [erased],
      chunk: { index: 0, count: 1 },
    },
    markedEventId: "event-1",
    deliveryAttempt: 1,
  });

describe.skipIf(!clickHouseUrl)("erasing log's records of traces (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const erasureClient = vendorQueryClient({ vendor: clickHouse, indexes: [] });
    repository = ClickHouseCanonicalLogRecordAppendRepository.create({
      resolveClient: ClickHouseCanonicalLogRecordAppendRepository.resolverOver(erasureClient),
      defaultRetentionDays: 30,
      erasureClient,
    });
    service = erasureService({ client: erasureClient });
    const seeded: Seeded[] = [
      { tenantId: project, traceId: erased },
      { tenantId: project, traceId: kept },
      { tenantId: otherProject, traceId: erased },
    ];
    await clickHouse.insert({
      table: "log_records",
      values: seeded.map(record),
      format: "JSONEachRow",
    });
    await clickHouse.insert({
      table: "event_log",
      values: seeded.map(event),
      format: "JSONEachRow",
    });
  }, 600_000);

  afterAll(async () => {
    await clickHouse?.close();
  });

  /** @scenario The background job erases the trace's rows from storage */
  it("erases the trace's log records and their events, and keeps every other trace's", async () => {
    expect(await recordsOf({ tenantId: project, traceId: erased })).toBe(1);
    expect(await eventsOf({ tenantId: project, traceId: erased })).toBe(1);

    await eraseTrace();

    expect(await recordsOf({ tenantId: project, traceId: erased })).toBe(0);
    expect(await eventsOf({ tenantId: project, traceId: erased })).toBe(0);
    expect(await recordsOf({ tenantId: project, traceId: kept })).toBe(1);
    expect(await eventsOf({ tenantId: project, traceId: kept })).toBe(1);
    expect(await recordsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
    expect(await eventsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
  });

  it("treats a repeat as a no-op", async () => {
    await eraseTrace();

    expect(await recordsOf({ tenantId: project, traceId: erased })).toBe(0);
    expect(await recordsOf({ tenantId: project, traceId: kept })).toBe(1);
  });
});
