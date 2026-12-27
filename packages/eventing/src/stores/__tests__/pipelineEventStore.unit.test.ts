/**
 * @vitest-environment node
 *
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import type { Event } from "../../domain/types.ts";
import { EventSourcing } from "../../eventSourcing.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import { MemoryFoldStore } from "../../projections/__tests__/memoryFoldStore.fixture.ts";
import type { FoldProjectionDefinition } from "../../projections/foldProjection.types.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventUtils } from "../../utils/event.utils.ts";
import type { EventStore } from "../eventStore.types.ts";
import { EventStoreMemory } from "../eventStoreMemory.ts";
import { EventStoreProducerOnly } from "../eventStoreProducerOnly.ts";
import { PipelineEventStore } from "../pipelineEventStore.ts";

const TENANT = "organization-1";
const AGGREGATE_ID = "connection-1";
const ERASURE_ID = "erasure-1";
let clock = 1_759_651_200_000;

const openedEventSchema = testEventSchema("own.connection.opened", z.object({ note: z.string() }));
const renamedEventSchema = testEventSchema(
  "own.connection.renamed",
  z.object({ note: z.string() }),
);
type OpenedEvent = z.infer<typeof openedEventSchema>;
type ConnectionEvent = OpenedEvent | z.infer<typeof renamedEventSchema>;

function connectionPipeline() {
  return definePipeline({
    name: "own_connections",
    aggregate: defineAggregate({ type: "own_connection" }),
  })
    .withEvents([openedEventSchema, renamedEventSchema])
    .build();
}

interface ConnectionNotes {
  notes: string[];
  lastEventOccurredAt: number;
}

function connectionNotesFold(
  store: MemoryFoldStore<ConnectionNotes>,
): FoldProjectionDefinition<ConnectionNotes, ConnectionEvent> & { name: "connectionNotes" } {
  return {
    name: "connectionNotes",
    version: "2026-12-02",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: ["own.connection.opened", "own.connection.renamed"],
    init: () => ({ notes: [], lastEventOccurredAt: 0 }),
    apply: (state, event) => ({
      notes: [...state.notes, event.data.note],
      lastEventOccurredAt: event.occurredAt,
    }),
    store,
  };
}

function eventOf({
  type,
  aggregateType = "own_connection",
  note,
  tenantId = TENANT,
  aggregateId = AGGREGATE_ID,
}: {
  type: ConnectionEvent["type"];
  aggregateType?: string;
  note: string;
  tenantId?: string;
  aggregateId?: string;
}): Event {
  return EventUtils.createEvent({
    aggregateType,
    aggregateId,
    tenantId: createTenantId(tenantId),
    type,
    version: "2026-10-05",
    data: { note },
    createdAt: (clock += 1000),
  });
}

const isConnectionEvent = (event: unknown): event is ConnectionEvent =>
  openedEventSchema.validate(event) || renamedEventSchema.validate(event);

const isOpenedEvent = (event: unknown): event is OpenedEvent => openedEventSchema.validate(event);

function boundStore(log: EventStore = EventStoreMemory.createForTesting()) {
  const store = PipelineEventStore.create({ pipeline: "own_connections", log: () => log });
  store.bindTo(connectionPipeline());
  return { store, log };
}

/** A log holding only what every event store must: no erase, and no find by trace. */
function logWithoutErasure(): EventStore {
  const memory = EventStoreMemory.createForTesting();
  return {
    getEvent: (input) => memory.getEvent(input),
    getEvents: (request) => memory.getEvents(request),
    findEventsOfAggregates: (request) => memory.findEventsOfAggregates(request),
    findEventKeysOfAggregates: (request) => memory.findEventKeysOfAggregates(request),
    getEventsOccurredSince: (request) => memory.getEventsOccurredSince(request),
    getEventsUpTo: (request) => memory.getEventsUpTo(request),
    countEventsBefore: (request) => memory.countEventsBefore(request),
    storeEvents: (events, context, aggregateType) =>
      memory.storeEvents(events, context, aggregateType),
  };
}

function readAll(store: PipelineEventStore) {
  return store.read({ tenantId: TENANT, aggregateId: AGGREGATE_ID, accepts: isConnectionEvent });
}

describe("PipelineEventStore", () => {
  describe("given a store bound to the aggregate its definition declares", () => {
    /** @scenario "A pipeline appends events to its own aggregate and reads them back" */
    it("answers what it appended, oldest first", async () => {
      const { store } = boundStore();
      const opened = eventOf({ type: "own.connection.opened", note: "first" });
      const renamed = eventOf({ type: "own.connection.renamed", note: "second" });

      await store.append({ tenantId: TENANT, events: [opened, renamed] });

      const read = await readAll(store);
      expect(read.map((event) => event.id)).toEqual([opened.id, renamed.id]);
    });

    /** @scenario "A read answers only the events the reader accepts" */
    it("keeps only the events the reader accepts", async () => {
      const { store } = boundStore();
      const opened = eventOf({ type: "own.connection.opened", note: "first" });
      await store.append({
        tenantId: TENANT,
        events: [opened, eventOf({ type: "own.connection.renamed", note: "second" })],
      });

      const read = await store.read({
        tenantId: TENANT,
        aggregateId: AGGREGATE_ID,
        accepts: isOpenedEvent,
      });

      expect(read.map((event) => event.id)).toEqual([opened.id]);
    });

    /** @scenario "A read never answers another aggregate type's stream" */
    it("answers none of another aggregate type's events under the same id", async () => {
      const log = EventStoreMemory.createForTesting();
      const foreign = eventOf({
        type: "own.connection.opened",
        aggregateType: "other_aggregate",
        note: "not ours",
      });
      await log.storeEvents([foreign], { tenantId: createTenantId(TENANT) }, "other_aggregate");
      const { store } = boundStore(log);

      expect(await readAll(store)).toEqual([]);
    });

    /** @scenario "An append of another aggregate type's event is refused" */
    it("refuses an event of another aggregate type and writes nothing", async () => {
      const { store, log } = boundStore();
      const foreign = eventOf({
        type: "own.connection.opened",
        aggregateType: "other_aggregate",
        note: "not ours",
      });

      await expect(
        store.append({
          tenantId: TENANT,
          events: [eventOf({ type: "own.connection.opened", note: "ours" }), foreign],
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: {
          pipeline: "own_connections",
          operation: "append",
          aggregateType: "other_aggregate",
        },
      });
      const written = await log.getEvents({
        aggregateId: AGGREGATE_ID,
        context: { tenantId: createTenantId(TENANT) },
        aggregateType: "own_connection",
      });
      expect(written).toEqual([]);
    });
  });

  describe("given many of the pipeline's own aggregates read at once", () => {
    const OTHER_TENANT = "organization-2";
    const SECOND_ID = "connection-2";
    const EMPTY_ID = "connection-3";

    /** @scenario "One read answers many of a pipeline's own aggregates, each oldest first" */
    it("answers each asked aggregate's accepted events, oldest first, from one log read", async () => {
      const { store, log } = boundStore();
      const firstOpened = eventOf({ type: "own.connection.opened", note: "1a" });
      const secondOpened = eventOf({
        type: "own.connection.opened",
        note: "2a",
        tenantId: OTHER_TENANT,
        aggregateId: SECOND_ID,
      });
      const firstRenamed = eventOf({ type: "own.connection.renamed", note: "1b" });
      const secondRenamed = eventOf({
        type: "own.connection.renamed",
        note: "2b",
        tenantId: OTHER_TENANT,
        aggregateId: SECOND_ID,
      });
      await store.append({ tenantId: TENANT, events: [firstOpened, firstRenamed] });
      await store.append({ tenantId: OTHER_TENANT, events: [secondOpened, secondRenamed] });
      const getEvents = vi.spyOn(log, "getEvents");
      const findEventsOfAggregates = vi.spyOn(log, "findEventsOfAggregates");

      const found = await store.findAggregates({
        aggregates: [
          { tenantId: OTHER_TENANT, aggregateId: SECOND_ID },
          { tenantId: TENANT, aggregateId: EMPTY_ID },
          { tenantId: TENANT, aggregateId: AGGREGATE_ID },
        ],
        accepts: isConnectionEvent,
      });

      expect(findEventsOfAggregates).toHaveBeenCalledTimes(1);
      expect(getEvents).not.toHaveBeenCalled();
      expect(
        found.map(({ tenantId, aggregateId, events }) => ({
          tenantId,
          aggregateId,
          ids: events.map((event) => event.id),
        })),
      ).toEqual([
        {
          tenantId: OTHER_TENANT,
          aggregateId: SECOND_ID,
          ids: [secondOpened.id, secondRenamed.id],
        },
        { tenantId: TENANT, aggregateId: EMPTY_ID, ids: [] },
        { tenantId: TENANT, aggregateId: AGGREGATE_ID, ids: [firstOpened.id, firstRenamed.id] },
      ]);
    });

    /** @scenario "A read of many aggregates answers no stream it was not asked for" */
    it("answers none of another aggregate type's or another tenant's stream", async () => {
      const log = EventStoreMemory.createForTesting();
      const foreignType = eventOf({
        type: "own.connection.opened",
        aggregateType: "other_aggregate",
        note: "not ours",
      });
      await log.storeEvents([foreignType], { tenantId: createTenantId(TENANT) }, "other_aggregate");
      const { store } = boundStore(log);
      const otherTenant = eventOf({
        type: "own.connection.opened",
        note: "not asked",
        tenantId: OTHER_TENANT,
      });
      await store.append({ tenantId: OTHER_TENANT, events: [otherTenant] });

      const found = await store.findAggregates({
        aggregates: [{ tenantId: TENANT, aggregateId: AGGREGATE_ID }],
        accepts: isConnectionEvent,
      });

      expect(found).toEqual([{ tenantId: TENANT, aggregateId: AGGREGATE_ID, events: [] }]);
    });

    it("refuses before its definition is built, naming the read", async () => {
      const store = PipelineEventStore.create({
        pipeline: "own_connections",
        log: () => EventStoreMemory.createForTesting(),
      });

      await expect(
        store.findAggregates({
          aggregates: [{ tenantId: TENANT, aggregateId: AGGREGATE_ID }],
          accepts: isConnectionEvent,
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "read" },
      });
    });
  });

  describe("given the pipeline erases one of its own aggregates", () => {
    const KEPT_ID = "connection-kept";

    /** @scenario "A pipeline erases the events of its own named aggregates" */
    it("deletes only that aggregate's events, and a repeat erases nothing", async () => {
      const log = EventStoreMemory.createForTesting();
      const { store } = boundStore(log);
      const kept = eventOf({ type: "own.connection.opened", note: "kept", aggregateId: KEPT_ID });
      await store.append({
        tenantId: TENANT,
        events: [eventOf({ type: "own.connection.opened", note: "erased" }), kept],
      });
      const foreign = eventOf({
        type: "own.connection.opened",
        aggregateType: "other_aggregate",
        note: "not ours",
      });
      await log.storeEvents([foreign], { tenantId: createTenantId(TENANT) }, "other_aggregate");

      await store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID] });
      await store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID] });

      expect(await readAll(store)).toEqual([]);
      const left = await store.read({
        tenantId: TENANT,
        aggregateId: KEPT_ID,
        accepts: isConnectionEvent,
      });
      expect(left.map((event) => event.id)).toEqual([kept.id]);
      const foreignLeft = await log.getEvents({
        aggregateId: AGGREGATE_ID,
        context: { tenantId: createTenantId(TENANT) },
        aggregateType: "other_aggregate",
      });
      expect(foreignLeft.map((event) => event.id)).toEqual([foreign.id]);
    });

    /** @scenario "An erase over an event log that cannot erase is refused by name" */
    it("refuses by name when the log cannot erase", async () => {
      const { store } = boundStore(logWithoutErasure());

      await expect(
        store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID] }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "erase" },
      });
    });
  });

  describe("given the pipeline finds its own aggregates by the traces their events name", () => {
    const naming = ({
      traceId,
      aggregateId = AGGREGATE_ID,
      aggregateType = "own_connection",
      tenantId = TENANT,
    }: {
      traceId: string;
      aggregateId?: string;
      aggregateType?: string;
      tenantId?: string;
    }): Event =>
      EventUtils.createEvent({
        aggregateType,
        aggregateId,
        tenantId: createTenantId(tenantId),
        type: "own.connection.opened",
        version: "2026-10-05",
        data: { note: "named", traceId },
        createdAt: (clock += 1000),
      });

    /** @scenario "A pipeline finds its own aggregates whose events name a trace" */
    it("answers its own aggregate once, not another tenant's, type's or trace's", async () => {
      const log = EventStoreMemory.createForTesting();
      const { store } = boundStore(log);
      await store.append({
        tenantId: TENANT,
        events: [
          naming({ traceId: "trace-1" }),
          naming({ traceId: "trace-1" }),
          naming({ traceId: "trace-2", aggregateId: "connection-2" }),
        ],
      });
      await store.append({
        tenantId: "organization-2",
        events: [
          naming({ traceId: "trace-1", aggregateId: "foreign", tenantId: "organization-2" }),
        ],
      });
      await log.storeEvents(
        [naming({ traceId: "trace-1", aggregateId: "other", aggregateType: "other_aggregate" })],
        { tenantId: createTenantId(TENANT) },
        "other_aggregate",
      );
      const find = (traceIds: string[]) =>
        store.findAggregateIdsOfTraces({ tenantId: TENANT, traceIdPath: ["traceId"], traceIds });

      expect(await find(["trace-1"])).toEqual([AGGREGATE_ID]);
      expect(await find([])).toEqual([]);
    });

    /** @scenario "A find by trace also finds an event that names the trace in a list" */
    it("answers the aggregates whose event lists the trace", async () => {
      const { store } = boundStore();
      const listing = (aggregateId: string, traceIds: string[]): Event =>
        EventUtils.createEvent({
          aggregateType: "own_connection",
          aggregateId,
          tenantId: createTenantId(TENANT),
          type: "own.connection.opened",
          version: "2026-10-05",
          data: { traceIds },
          createdAt: (clock += 1000),
        });
      await store.append({
        tenantId: TENANT,
        events: [listing("listed", ["trace-0", "trace-1"]), listing("not-listed", ["trace-2"])],
      });

      expect(
        await store.findAggregateIdsOfTraces({
          tenantId: TENANT,
          traceIdPath: ["traceIds"],
          traceIds: ["trace-1"],
        }),
      ).toEqual(["listed"]);
    });

    /** @scenario "A find by trace over an event log that cannot look one up is refused by name" */
    it("refuses by name when the log finds no aggregates by trace", async () => {
      const { store } = boundStore(logWithoutErasure());

      await expect(
        store.findAggregateIdsOfTraces({
          tenantId: TENANT,
          traceIdPath: ["traceId"],
          traceIds: ["trace-1"],
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "find" },
      });
    });
  });

  describe("given the pipeline erases one of its own aggregates' events of named traces", () => {
    function tracedEventOf({ note, traceId }: { note: string; traceId?: string }): Event {
      return EventUtils.createEvent({
        aggregateType: "own_connection",
        aggregateId: AGGREGATE_ID,
        tenantId: createTenantId(TENANT),
        type: "own.connection.opened",
        version: "2026-10-05",
        data: traceId === undefined ? { note } : { note, traceId },
        createdAt: (clock += 1000),
      });
    }

    /** @scenario "An erase scoped to traces deletes only the events naming them" */
    it("deletes only the events naming an erased trace, and a repeat erases nothing", async () => {
      const { store } = boundStore();
      const erased = tracedEventOf({ note: "erased", traceId: "trace-erased" });
      const kept = tracedEventOf({ note: "kept", traceId: "trace-kept" });
      const untraced = tracedEventOf({ note: "no trace" });
      await store.append({ tenantId: TENANT, events: [erased, kept, untraced] });

      const erase = () =>
        store.erase({
          tenantId: TENANT,
          aggregateIds: [AGGREGATE_ID],
          traceIdPath: ["traceId"],
          traceIds: ["trace-erased"],
        });
      await erase();
      await erase();

      expect((await readAll(store)).map((event) => event.id)).toEqual([kept.id, untraced.id]);
    });

    /** @scenario "An erase scoped to event ids deletes only those events" */
    it("deletes only the named events, nothing for no ids, and refuses ids with traces", async () => {
      const { store } = boundStore();
      const erased = tracedEventOf({ note: "erased" });
      const kept = tracedEventOf({ note: "kept" });
      await store.append({ tenantId: TENANT, events: [erased, kept] });

      await store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID], eventIds: [] });
      expect(await readAll(store)).toHaveLength(2);
      await expect(
        store.erase({
          tenantId: TENANT,
          aggregateIds: [AGGREGATE_ID],
          eventIds: [erased.id],
          traceIdPath: ["traceId"],
          traceIds: ["trace-erased"],
        }),
      ).rejects.toMatchObject({ name: "ValidationError", field: "eventIds" });

      await store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID], eventIds: [erased.id] });
      expect((await readAll(store)).map((event) => event.id)).toEqual([kept.id]);
    });

    /** @scenario "An erase naming a trace path without trace ids is refused" */
    it("refuses a scope naming only the path or only the trace ids, erasing nothing", async () => {
      const log = EventStoreMemory.createForTesting();
      const eraseAggregates = vi.spyOn(log, "eraseAggregates");
      const { store } = boundStore(log);
      await store.append({
        tenantId: TENANT,
        events: [tracedEventOf({ note: "kept", traceId: "trace-erased" })],
      });

      await expect(
        store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID], traceIdPath: ["traceId"] }),
      ).rejects.toMatchObject({ name: "ValidationError", field: "traceIds" });
      await expect(
        store.erase({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID], traceIds: ["trace-erased"] }),
      ).rejects.toMatchObject({ name: "ValidationError", field: "traceIdPath" });

      expect(eraseAggregates).not.toHaveBeenCalled();
      expect(await readAll(store)).toHaveLength(1);
    });
  });

  describe("given a store whose definition has not been built", () => {
    /** @scenario "A store used before its pipeline is built refuses by name" */
    it("refuses an append and a read, each naming the pipeline and itself", async () => {
      const store = PipelineEventStore.create({
        pipeline: "own_connections",
        log: () => EventStoreMemory.createForTesting(),
      });

      await expect(
        store.append({
          tenantId: TENANT,
          events: [eventOf({ type: "own.connection.opened", note: "x" })],
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "append" },
      });
      await expect(readAll(store)).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "read" },
      });
    });
  });

  describe("given the pipeline rebuilds its own aggregates", () => {
    const OTHER_ID = "connection-2";

    /** A runtime folding each connection's notes into memory rows, and the pipeline's own log. */
    function foldingRuntime() {
      const rows = new MemoryFoldStore<ConnectionNotes>();
      const runtime = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
      const definition = definePipeline({
        name: "own_connections",
        aggregate: defineAggregate({ type: "own_connection" }),
      })
        .withEvents([openedEventSchema, renamedEventSchema])
        .withClickHouseFoldProjection(connectionNotesFold(rows))
        .build();
      const store = PipelineEventStore.create({
        pipeline: "own_connections",
        log: () => runtime.eventStore,
        refold: () => (input) => runtime.refoldAggregates(input),
      });
      store.bindTo(definition);
      const { service } = runtime.register(definition);
      const notesOf = (aggregateId: string) =>
        rows
          .versionsOf({ tenantId: createTenantId(TENANT), aggregateId })
          .map(({ state }) => state.notes);
      const record = async ({ note, aggregateId }: { note: string; aggregateId: string }) => {
        const event = openedEventSchema.parse(
          eventOf({ type: "own.connection.opened", note, aggregateId }),
        );
        await service.storeEvents([event], { tenantId: createTenantId(TENANT) });
        await vi.waitFor(() => expect(notesOf(aggregateId).at(-1)).toContain(note));
        return event.id;
      };
      return { runtime, store, notesOf, record };
    }

    it("refolds the named aggregate's row from its events left, and no other row", async () => {
      const { runtime, store, notesOf, record } = foldingRuntime();
      const erased = await record({ note: "erased", aggregateId: AGGREGATE_ID });
      await record({ note: "left", aggregateId: AGGREGATE_ID });
      const unnamed = await record({ note: "not rebuilt", aggregateId: OTHER_ID });
      await store.erase({
        tenantId: TENANT,
        aggregateIds: [AGGREGATE_ID, OTHER_ID],
        eventIds: [erased, unnamed],
      });

      await store.rebuild({ tenantId: TENANT, aggregateIds: [], erasureId: ERASURE_ID });
      expect(notesOf(AGGREGATE_ID).at(-1)).toEqual(["erased", "left"]);

      await store.rebuild({
        tenantId: TENANT,
        aggregateIds: [AGGREGATE_ID],
        erasureId: ERASURE_ID,
      });
      expect(notesOf(AGGREGATE_ID)).toEqual([["left"]]);
      expect(notesOf(OTHER_ID)).toEqual([["not rebuilt"]]);
      await runtime.close();
    });

    /** @scenario "A rebuild in a process whose eventing cannot refold is refused by name" */
    it("refuses by name when the process's eventing does not refold", async () => {
      const { store } = boundStore();

      await expect(
        store.rebuild({ tenantId: TENANT, aggregateIds: [AGGREGATE_ID], erasureId: ERASURE_ID }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "rebuild" },
      });
    });
  });

  describe("given a process whose eventing opened no event log", () => {
    /** @scenario "A store in a process holding no event log refuses by name" */
    it("refuses an append and a read, each naming the pipeline and itself", async () => {
      const store = PipelineEventStore.create({ pipeline: "own_connections", log: () => void 0 });
      store.bindTo(connectionPipeline());

      await expect(
        store.append({
          tenantId: TENANT,
          events: [eventOf({ type: "own.connection.opened", note: "x" })],
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "append" },
      });
      await expect(readAll(store)).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { pipeline: "own_connections", operation: "read" },
      });
    });
  });

  describe("given a producer-only process's event log", () => {
    /** @scenario "A producer-only process keeps the producer's refusal" */
    it("refuses an append and a read with the producer's own refusal", async () => {
      const { store } = boundStore(EventStoreProducerOnly.create({ processName: "langwatch-api" }));

      await expect(
        store.append({
          tenantId: TENANT,
          events: [eventOf({ type: "own.connection.opened", note: "x" })],
        }),
      ).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { processName: "langwatch-api", operation: "storeEvents" },
      });
      await expect(readAll(store)).rejects.toMatchObject({
        name: "ConfigurationError",
        context: { processName: "langwatch-api", operation: "getEvents" },
      });
    });
  });

  describe("given a runtime with an event store and the pipeline registered on it", () => {
    /** @scenario "An append lands in the event log its runtime folds from" */
    it("appends into the runtime's own event store under the pipeline's aggregate type", async () => {
      const runtimeStore = EventStoreMemory.createForTesting();
      const runtime = EventSourcing.createForTesting({ eventStore: runtimeStore });
      const definition = connectionPipeline();
      runtime.register(definition);
      const store = PipelineEventStore.create({
        pipeline: definition.metadata.name,
        log: () => runtime.eventStore,
      });
      store.bindTo(definition);
      const opened = eventOf({ type: "own.connection.opened", note: "first" });

      await store.append({ tenantId: TENANT, events: [opened] });

      const held = await runtimeStore.getEvents({
        aggregateId: AGGREGATE_ID,
        context: { tenantId: createTenantId(TENANT) },
        aggregateType: "own_connection",
      });
      expect(held.map((event) => event.id)).toEqual([opened.id]);
    });
  });
});
