/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Scenario's part of a GDPR erasure (ADR-217) over the migrated ClickHouse: a run that produced an
 * erased trace goes whole, with its events; a kept trace's run and another project's stay.
 */
import { randomUUID } from "node:crypto";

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
  type EventingClickHouseClient,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ScenarioTraceErasureService } from "../../../services/scenario-trace-erasure.service.ts";
import { SimulationClickHouseRepository } from "../simulation-clickhouse.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const project = `test-scenario-erasure-${tag}`;
const otherProject = `test-scenario-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let clickHouse: ClickHouseClient;
let repository: SimulationClickHouseRepository;
let service: ScenarioTraceErasureService;
const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 30 });
type VendorClient = ReturnType<typeof vendorQueryClient>;

interface Seeded {
  tenantId: string;
  traceId: string;
}

const runIdOf = ({ tenantId, traceId }: Seeded): string => `${tenantId}:${traceId}:run`;
const now = (): string => new Date().toISOString();

const run = (seeded: Seeded) => ({
  ProjectionId: runIdOf(seeded),
  TenantId: seeded.tenantId,
  ScenarioRunId: runIdOf(seeded),
  ScenarioId: "scenario",
  BatchRunId: "batch",
  ScenarioSetId: "set",
  TraceIds: [seeded.traceId],
  StartedAt: now(),
  CreatedAt: now(),
  UpdatedAt: now(),
});

const event = (seeded: Seeded) => ({
  TenantId: seeded.tenantId,
  IdempotencyKey: runIdOf(seeded),
  AggregateType: "simulation_run",
  AggregateId: runIdOf(seeded),
  EventId: `${runIdOf(seeded)}:event`,
  EventType: "lw.simulation_run.message_snapshot",
  EventVersion: "1",
  EventTimestamp: Date.now(),
  // A zero occurrence would sit past its retention TTL, which the erase's mutation applies.
  EventOccurredAt: Date.now(),
  EventPayload: JSON.stringify({
    traceIds: [seeded.traceId],
    messages: [{ content: "personal data" }],
  }),
});

async function countOf({
  table,
  column,
  seeded,
}: {
  table: string;
  column: string;
  seeded: Seeded;
}): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM ${table} WHERE TenantId = {tenantId:String} AND ${column} = {id:String}`,
    query_params: { tenantId: seeded.tenantId, id: runIdOf(seeded) },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

const rowsOf = async (seeded: Seeded): Promise<number[]> => [
  await countOf({ table: "simulation_runs", column: "ScenarioRunId", seeded }),
  await countOf({ table: "event_log", column: "AggregateId", seeded }),
];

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

/** The erasure service over these rows and the simulation_processing pipeline's own event store. */
function erasureService({ client }: { client: VendorClient }): ScenarioTraceErasureService {
  const eventLog: EventingClickHouseClient = {
    query: ({ query, query_params, format }) => clickHouse.query({ query, query_params, format }),
    insert: ({ table, values, format }) =>
      clickHouse.insert({ table, values: [...values], format }),
  };
  const eventStore = EventingClickHouseEventStore.create({
    repository: EventingClickHouseEventRepository.create({
      resolveClient: async () => eventLog,
      retention,
      erasureClient: client,
    }),
    retention,
  });
  const ownEvents = PipelineEventStore.create({
    pipeline: "simulation_processing",
    log: () => eventStore,
  });
  ownEvents.bindTo({ aggregate: { type: "simulation_run" } });
  const sender = {
    send: async () => {},
    sendBatch: async () => {},
    close: async () => {},
    waitUntilReady: async () => {},
  };
  const created = ScenarioTraceErasureService.create({
    rows: repository,
    retention: { resolve: () => Promise.resolve(null) },
  });
  created.connect({ recordTraceRowsErased: sender, recordTraceRowsEraseFailed: sender });
  created.bindRunEvents(ownEvents);
  const erasureEvents = PipelineEventStore.create({
    pipeline: "scenario_trace_erasure",
    log: () => eventStore,
  });
  erasureEvents.bindTo(created.pipeline);
  created.bindErasureEvents(erasureEvents);
  return created;
}

const eraseTrace = (traceId = erased) =>
  service.eraseMarkedTraces({
    marked: {
      requestId: `request-${traceId}`,
      organizationId: "org-1",
      projectId: project,
      requestedByUserId: "user-1",
      traceIds: [traceId],
      chunk: { index: 0, count: 1 },
    },
    markedEventId: "event-1",
    deliveryAttempt: 1,
  });

describe.skipIf(!clickHouseUrl)("erasing scenario's runs of traces (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    const erasureClient = vendorQueryClient({ vendor: clickHouse, indexes: [] });
    repository = SimulationClickHouseRepository.create(async () => {
      throw new Error("the erase reads through its routed client only");
    }, erasureClient);
    service = erasureService({ client: erasureClient });
    const seeded: Seeded[] = [
      { tenantId: project, traceId: erased },
      { tenantId: project, traceId: kept },
      { tenantId: otherProject, traceId: erased },
    ];
    await clickHouse.insert({
      table: "simulation_runs",
      values: seeded.map(run),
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
  it("erases the run that produced the trace and its events, and keeps the rest", async () => {
    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([1, 1]);

    await eraseTrace();

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1]);
    expect(await rowsOf({ tenantId: otherProject, traceId: erased })).toEqual([1, 1]);
  });

  /** @scenario An owner's stored event is erased although its projection was refused */
  it("erases the event of a run that has no row", async () => {
    const unprojected: Seeded = { tenantId: project, traceId: `${tag}-unprojected` };
    await clickHouse.insert({
      table: "event_log",
      values: [event(unprojected)],
      format: "JSONEachRow",
    });
    expect(await rowsOf(unprojected)).toEqual([0, 1]);

    await eraseTrace(unprojected.traceId);

    expect(await rowsOf(unprojected)).toEqual([0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1]);
  });

  it("treats a repeat as a no-op", async () => {
    await eraseTrace();

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1]);
  });
});
