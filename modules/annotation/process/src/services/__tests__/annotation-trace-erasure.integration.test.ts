/**
 * @vitest-environment node
 *
 * Annotation's erasure over real annotation rows (Postgres) and the events they left in a real
 * event log (ClickHouse), through the pipeline's own event store (ADR-217 §11).
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId, PipelineEventStore } from "@langwatch/eventing";
import {
  type EventingClickHouseClient,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
  type EventLogErasureClient,
} from "@langwatch/eventing/server";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
  PrismaQueryGuard,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { recordingLifecycleSenders } from "../../eventing/__tests__/annotation-lifecycle.fixture.ts";
import { buildAnnotationLifecyclePipeline } from "../../eventing/annotation-lifecycle.pipeline.ts";
import { PrismaAnnotationQueueItemRepository } from "../../repositories/prisma/prisma.annotation-queue-item.repository.ts";
import { PrismaAnnotationRepository } from "../../repositories/prisma/prisma.annotation.repository.ts";
import { AnnotationFactsService } from "../annotation-facts.service.ts";
import { AnnotationTraceErasureService } from "../annotation-trace-erasure.service.ts";
import { AnnotationService } from "../annotation.service.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const clickHouseUrl = process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI_CLICKHOUSE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("langwatch:annotation:test:trace-erasure"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;
const prisma = connection?.client as PrismaClient;

const suffix = nanoid().replaceAll(/[^A-Za-z0-9]/g, "x");
const database = `annotation_erasure_${suffix}`;
const projectId = `test-project-annotation-events-${suffix}`;
const erasedTraceId = `test-trace-erased-${suffix}`;
const keptTraceId = `test-trace-kept-${suffix}`;

const quoted = (value: string) =>
  `'${value.replaceAll("\\", "\\\\").replaceAll("'", String.raw`\'`)}'`;
const parameter = (value: unknown) =>
  Array.isArray(value) ? `[${value.map((item) => quoted(String(item))).join(",")}]` : String(value);

/** One statement over ClickHouse's HTTP interface, in this suite's own database. */
async function clickHouse({
  sql,
  params = {},
  settings = {},
  body,
  inDatabase = true,
}: {
  sql: string;
  params?: Record<string, unknown>;
  settings?: Record<string, string | number>;
  body?: string;
  inDatabase?: boolean;
}): Promise<string> {
  const url = new URL(clickHouseUrl ?? "");
  const user = decodeURIComponent(url.username) || "default";
  const key = decodeURIComponent(url.password);
  const search = new URLSearchParams({ date_time_input_format: "best_effort" });
  if (inDatabase) search.set("database", database);
  for (const [name, value] of Object.entries(settings)) search.set(name, String(value));
  for (const [name, value] of Object.entries(params)) search.set(`param_${name}`, parameter(value));
  if (body !== undefined) search.set("query", sql);
  const response = await fetch(`${url.protocol}//${url.host}/?${search.toString()}`, {
    method: "POST",
    headers: { "X-ClickHouse-User": user, "X-ClickHouse-Key": key },
    body: body ?? sql,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text;
}

const rowsOf = <Row>(text: string): Row[] =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line): Row => JSON.parse(line));

const eventLogClient: EventingClickHouseClient = {
  query: async ({ query, query_params }) => {
    const text = await clickHouse({ sql: `${query} FORMAT JSONEachRow`, params: query_params });
    return { json: async <Row>() => rowsOf<Row>(text) };
  },
  insert: ({ table, values, clickhouse_settings }) =>
    clickHouse({
      sql: `INSERT INTO ${table} FORMAT JSONEachRow`,
      settings: clickhouse_settings,
      body: values.map((value) => JSON.stringify(value)).join("\n"),
    }),
};

const mutate: EventLogErasureClient["mutate"] = async ({ mutations }) => {
  for (const { table, change, where, params } of mutations) {
    await clickHouse({
      sql: `ALTER TABLE ${table} ${change} WHERE ${where}`,
      params,
      settings: { mutations_sync: 2 },
    });
  }
};

const erasureClient: EventLogErasureClient = {
  mutate,
  sendMutations: mutate,
  command: async ({ sql, params, settings }) => {
    await clickHouse({ sql, params, settings });
  },
  query: async ({ sql, params }) => ({
    rows: rowsOf(await clickHouse({ sql: `${sql} FORMAT JSONEachRow`, params })),
  }),
};

const storedEvents = async (annotationId: string): Promise<string[]> =>
  rowsOf<{ EventType: string }>(
    await clickHouse({
      sql:
        "SELECT EventType FROM event_log WHERE TenantId = {tenantId:String} " +
        "AND AggregateId = {annotationId:String} ORDER BY EventType FORMAT JSONEachRow",
      params: { tenantId: projectId, annotationId },
    }),
  ).map((row) => row.EventType);

describe.skipIf(!databaseUrl || !clickHouseUrl)(
  "erasing the events of a project's annotations on traces deleted forever",
  () => {
    const annotations = PrismaAnnotationRepository.create({ prisma });
    const queueItems = PrismaAnnotationQueueItemRepository.create({ prisma });
    const retention = { defaultRetentionDays: 0 };
    const log = EventingClickHouseEventStore.create({
      repository: EventingClickHouseEventRepository.create({
        resolveClient: async () => eventLogClient,
        retention,
        erasureClient,
      }),
      retention,
    });
    const eventStore = PipelineEventStore.create({
      pipeline: "annotation_lifecycle",
      log: () => log,
    });
    eventStore.bindTo(
      buildAnnotationLifecyclePipeline({ erasedTraces: { findErasedTraceIds: async () => [] } }),
    );

    const rowIds = async () =>
      (await prisma.annotation.findMany({ where: { projectId }, orderBy: { id: "asc" } })).map(
        (row) => row.id,
      );

    /** Annotation's write service, its events stored in the real log by `store`. */
    function writing() {
      const recording = recordingLifecycleSenders();
      const facts = AnnotationFactsService.create();
      facts.connect(recording.senders);
      const service = AnnotationService.create({ repository: annotations, facts });
      const store = () =>
        log.storeEvents(recording.events(), { tenantId: createTenantId(projectId) }, "annotation");
      const create = (id: string, traceId: string) =>
        service.create({
          id,
          projectId,
          traceId,
          comment: "the caller's words",
          isThumbsUp: null,
          expectedOutput: null,
          scoreOptions: {},
        });
      return { service, store, create };
    }

    function erasing({ failQueueItemsOnce = false } = {}) {
      const recording = recordingLifecycleSenders();
      const facts = AnnotationFactsService.create();
      facts.connect(recording.senders);
      let fails = failQueueItemsOnce;
      const service = AnnotationTraceErasureService.create({
        annotations,
        queueItems: {
          eraseTraces: async (input) => {
            if (fails) {
              fails = false;
              throw new Error("Postgres refused the delete");
            }
            return queueItems.eraseTraces(input);
          },
        },
        events: () => eventStore,
        record: (fact) => facts.traceRowsErased(fact),
        recordFailed: (fact) => facts.traceRowsEraseFailed(fact),
      });
      const deliver = () =>
        service.eraseMarkedTraces({
          marked: {
            requestId: `request-${suffix}`,
            organizationId: "org-1",
            projectId,
            requestedByUserId: "user-1",
            traceIds: [erasedTraceId],
            chunk: { index: 0, count: 1 },
          },
          markedEventId: "event-1",
          deliveryAttempt: 1,
        });
      return { deliver, recorded: () => recording.events() };
    }

    beforeAll(async () => {
      await clickHouse({ sql: `CREATE DATABASE ${database}`, inDatabase: false });
      // The event log as goose 00002 and 00032 shape it.
      await clickHouse({
        sql:
          "CREATE TABLE event_log (TenantId String, IdempotencyKey String, " +
          "AggregateType LowCardinality(String), AggregateId String, EventId String, " +
          "EventType LowCardinality(String), EventVersion LowCardinality(String), " +
          "EventTimestamp UInt64, EventPayload String, ProcessingTraceparent String DEFAULT '', " +
          "EventOccurredAt UInt64 DEFAULT 0, _retention_days UInt16 DEFAULT 308) " +
          "ENGINE = ReplacingMergeTree(EventTimestamp) " +
          "PARTITION BY toYearWeek(toDateTime64(EventOccurredAt / 1000, 3)) " +
          "ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey)",
      });
    });

    afterAll(async () => {
      await prisma.annotation.deleteMany({ where: { projectId } });
      await clickHouse({ sql: `DROP DATABASE IF EXISTS ${database}`, inDatabase: false });
    });

    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases them on the retry after a half-done delivery, and keeps other traces' events", async () => {
      const { store, create } = writing();
      const erasedId = `erased-${suffix}`;
      const keptId = `kept-${suffix}`;
      await create(erasedId, erasedTraceId);
      await create(keptId, keptTraceId);
      await store();
      expect(await storedEvents(erasedId)).toEqual(["lw.annotation.created"]);

      const { deliver, recorded } = erasing({ failQueueItemsOnce: true });
      await expect(deliver()).rejects.toThrow("Postgres refused the delete");
      expect(recorded()).toEqual([]);
      expect(await rowIds()).toEqual([erasedId, keptId]);

      await deliver();

      expect(await storedEvents(erasedId)).toEqual([]);
      expect(await storedEvents(keptId)).toEqual(["lw.annotation.created"]);
      expect(await rowIds()).toEqual([keptId]);
      expect(recorded().map((event) => event.type)).toEqual(["lw.annotation.trace_rows_erased"]);
    });

    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases the events of an annotation deleted before its trace was erased", async () => {
      const { service, store, create } = writing();
      const deletedId = `deleted-${suffix}`;
      await create(deletedId, erasedTraceId);
      await service.delete({ id: deletedId, projectId });
      await store();
      expect(await storedEvents(deletedId)).toEqual([
        "lw.annotation.created",
        "lw.annotation.deleted",
      ]);

      await erasing().deliver();

      expect(await storedEvents(deletedId)).toEqual([]);
    });
  },
);
