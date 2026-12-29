import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type Mock, vi } from "vitest";
import { z } from "zod";

import type { AggregateType } from "../../domain/aggregateType.ts";
import type { TenantId } from "../../domain/tenantId.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import { type Event, EventSchema, type EventType, type Projection } from "../../domain/types.ts";
import type { GlobalProjection } from "../../pipeline/staticBuilder.types.ts";
import { ensureJsonSafe, type JsonValue } from "../../process-manager/json.ts";
import type { ProcessIntent } from "../../process-manager/processManager.types.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
} from "../../projections/foldProjection.types.ts";
import type {
  AppendStore,
  MapProjectionDefinition,
} from "../../projections/mapProjection.types.ts";
import type { EventStore, EventStoreReadContext } from "../../stores/eventStore.types.ts";
import type { EventSubscriberDefinition } from "../../subscribers/eventSubscriber.types.ts";
import { QueueManager } from "../queues/queueManager.ts";

export const TEST_EVENT_TYPES = ["test.event.one", "test.event.two"] as const;
/** A whole test event schema for `.withEvents`, the envelope plus one type literal and its data. */
export function testEventSchema<const Type extends string, Data extends z.ZodType>(
  type: Type,
  data: Data,
) {
  return z.object({ ...EventSchema.shape, type: z.literal(type), data });
}

export const TEST_EVENT_SCHEMAS = [
  testEventSchema(TEST_EVENT_TYPES[0], z.object({ result: z.string() })),
  testEventSchema(TEST_EVENT_TYPES[1], z.object({ result: z.string() })),
] as const;

export const TEST_COMMAND_TYPES = ["test.command.run"] as const;

/**
 * Creates a mock QueueManager. Defaults to the inline (no-queue) configuration
 * so routers process projections and subscribers synchronously without Redis or
 * a queue.
 */
export function createMockQueueManager(overrides?: {
  hasProjectionSubscriberQueues?: boolean;
  getProjectionSubscriberQueue?: QueueManager<Event>["getProjectionSubscriberQueue"];
  hasSubscriberQueues?: boolean;
  getSubscriberQueue?: QueueManager<Event>["getSubscriberQueue"];
}): QueueManager<Event> {
  const queueManager = new QueueManager<Event>({
    parseEvent: parseTestEvent,
    aggregateType: createTestAggregateType(),
    pipelineName: "test_pipeline",
  });
  vi.spyOn(queueManager, "hasProjectionQueues").mockReturnValue(false);
  vi.spyOn(queueManager, "hasHandlerQueues").mockReturnValue(false);
  vi.spyOn(queueManager, "hasSubscriberQueues").mockReturnValue(
    overrides?.hasSubscriberQueues ?? false,
  );
  vi.spyOn(queueManager, "hasProjectionSubscriberQueues").mockReturnValue(
    overrides?.hasProjectionSubscriberQueues ?? false,
  );
  vi.spyOn(queueManager, "getProjectionQueue").mockReturnValue(undefined);
  vi.spyOn(queueManager, "getHandlerQueue").mockReturnValue(undefined);
  vi.spyOn(queueManager, "getSubscriberQueue").mockImplementation(
    overrides?.getSubscriberQueue ?? (() => undefined),
  );
  vi.spyOn(queueManager, "getProjectionSubscriberQueue").mockImplementation(
    overrides?.getProjectionSubscriberQueue ?? (() => undefined),
  );
  vi.spyOn(queueManager, "close").mockResolvedValue(void 0);
  vi.spyOn(queueManager, "waitUntilReady").mockResolvedValue(void 0);
  vi.spyOn(queueManager, "initializeProjectionQueues").mockReturnValue(void 0);
  vi.spyOn(queueManager, "initializeHandlerQueues").mockReturnValue(void 0);
  vi.spyOn(queueManager, "initializeSubscriberQueues").mockReturnValue(void 0);
  vi.spyOn(queueManager, "initializeProjectionSubscriberQueues").mockReturnValue(void 0);
  return queueManager;
}

/**
 * Creates a mock EventStore with default implementations. Each member is
 * returned as its mock, so a test asserts on it directly.
 */
export function createMockEventStore<T extends Event>(): {
  [K in keyof EventStore<T>]: Mock<NonNullable<EventStore<T>[K]>>;
} {
  const mockStore = {
    storeEvents: vi.fn().mockResolvedValue(void 0),
    getEvent: vi.fn(),
    getEvents: vi.fn().mockResolvedValue([]),
    findEventsOfAggregates: vi.fn().mockResolvedValue([]),
    findEventKeysOfAggregates: vi.fn().mockResolvedValue([]),
    getEventsOccurredSince: vi.fn().mockResolvedValue([]),
    getEventsUpTo: vi
      .fn()
      .mockImplementation(async ({ aggregateId, context, aggregateType, upToEvent }) => {
        // Default implementation: get all events and filter
        const allEvents = await mockStore.getEvents({ aggregateId, context, aggregateType });
        const upToIndex = allEvents.findIndex((e: T) => e.id === upToEvent.id);
        if (upToIndex === -1) {
          throw new Error(`Event ${upToEvent.id} not found in aggregate ${aggregateId}`);
        }
        return allEvents.slice(0, upToIndex + 1);
      }),
    countEventsBefore: vi.fn().mockResolvedValue(0),
  } satisfies EventStore<T>;
  return mockStore;
}

/**
 * Creates a mock FoldProjectionStore with default implementations.
 */
export function createMockFoldProjectionStore<State>(): FoldProjectionStore<State> {
  return {
    get: vi.fn().mockResolvedValue({ kind: "empty" }),
    store: vi.fn().mockResolvedValue(void 0),
  };
}

/**
 * Creates a mock AppendStore with default implementations.
 */
export function createMockAppendStore<Record>(): AppendStore<Record> {
  return {
    append: vi.fn().mockResolvedValue(void 0),
  };
}

/**
 * Creates a mock FoldProjectionDefinition for testing. `apply` is a
 * pass-through by default (returns state unchanged); override it on the
 * returned definition to test other behavior.
 */
export function createMockFoldProjectionDefinition<TEvent extends Event = Event>(
  name: string,
  overrides?: {
    store?: FoldProjectionStore<any>;
    init?: () => any;
    apply?: (state: any, event: TEvent) => any;
    eventTypes?: readonly string[];
    version?: string;
    options?: FoldProjectionDefinition<any, TEvent>["options"];
  },
): FoldProjectionDefinition<any, TEvent> {
  const store = overrides?.store ?? createMockFoldProjectionStore();
  return {
    name,
    version: overrides?.version ?? "2025-01-01",
    LastEventOccurredAtKey: "LastEventOccurredAt",
    eventTypes: overrides?.eventTypes ?? TEST_EVENT_TYPES,
    init: overrides?.init ?? vi.fn().mockReturnValue({}),
    apply: overrides?.apply ?? vi.fn().mockImplementation((state: any) => state),
    store,
    options: overrides?.options,
  };
}

/**
 * Creates a mock MapProjectionDefinition for testing. `map` returns the event
 * by default (pass-through); override it on the returned definition to test
 * other behavior.
 */
export function createMockMapProjectionDefinition<TEvent extends Event = Event>(
  name: string,
  overrides?: {
    store?: AppendStore<any>;
    map?: (event: TEvent) => any;
    eventTypes?: readonly string[];
    options?: MapProjectionDefinition<any, TEvent>["options"];
  },
): MapProjectionDefinition<any, TEvent> {
  const store = overrides?.store ?? createMockAppendStore();
  return {
    name,
    eventTypes: overrides?.eventTypes ?? [],
    map: overrides?.map ?? vi.fn().mockImplementation((event: TEvent) => event),
    store,
    options: overrides?.options,
  };
}

// Counter for generating unique event IDs in tests
let testEventIdCounter = 0;

/**
 * Creates a test event with predictable values.
 * IDs are auto-generated to be unique even for events with the same timestamp.
 */
/** A handler context's `intent` double: each declared name answers from its test factory. */
export function intentAccessorOf(
  factories: Readonly<Record<string, (key: string, payload: JsonValue) => ProcessIntent>>,
): (name: string, key: string, payload: unknown) => ProcessIntent {
  return (name, key, payload) => {
    const factory = factories[name];
    if (!factory) throw new Error(`The test declares no intent "${name}"`);
    return factory(key, ensureJsonSafe(payload));
  };
}

/** A built pipeline's subscriber on a peer pipeline's event, as it registers it. */
export function peerSubscriberOf({
  pipeline,
  name,
}: {
  pipeline: { metadata: { name: string }; globalProjections?: readonly GlobalProjection[] };
  name: string;
}): EventSubscriberDefinition {
  const lane = `${pipeline.metadata.name}.${name}`;
  const found: EventSubscriberDefinition[] = [];
  const registry = createApiFixture<Parameters<GlobalProjection["register"]>[0]>({
    registerEventSubscriber: (subscriber) => void found.push(subscriber),
  });
  pipeline.globalProjections?.find((declared) => declared.name === lane)?.register(registry);
  const [subscriber] = found;
  if (!subscriber) throw new Error(`The pipeline declares no peer subscriber "${lane}"`);
  return subscriber;
}

/** A standalone test job's payload read as a plain record. */
export function parseTestJobPayload(value: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(value);
}

/** The base event schema's parse, standing in for a test pipeline's declared schemas. */
export function parseTestEvent(value: unknown): Event {
  return EventSchema.parse(value);
}

export function createTestEvent(
  aggregateId: string,
  aggregateType: AggregateType,
  tenantId: TenantId,
  type: EventType = TEST_EVENT_TYPES[0],
  createdAt = 1000000,
  version = "2025-12-17",
  data: unknown = {},
  id?: string,
): Event {
  const uniqueId =
    id ?? `${createdAt}:${tenantId}:${aggregateId}:${aggregateType}:${testEventIdCounter++}`;
  return {
    id: uniqueId,
    aggregateId,
    aggregateType,
    tenantId,
    createdAt,
    occurredAt: createdAt,
    version,
    type,
    data,
  };
}

/**
 * Creates a test projection with predictable values.
 */
export function createTestProjection<Data = unknown>(
  aggregateId: string,
  tenantId: TenantId,
  data: Data = {} as Data,
  version = "2025-12-17",
  id?: string,
): Projection<Data> {
  return {
    id: id ?? `projection-${aggregateId}`,
    aggregateId,
    tenantId,
    version,
    data,
  };
}

/**
 * Creates a test EventStoreReadContext.
 */
export function createTestEventStoreReadContext<T extends Event>(
  tenantId: TenantId,
  metadata?: Record<string, unknown>,
): EventStoreReadContext<T> {
  return {
    tenantId,
    ...(metadata && { metadata }),
  };
}

/**
 * Creates a test TenantId.
 */
export function createTestTenantId(value = "test-tenant"): TenantId {
  return createTenantId(value);
}

/**
 * Creates a test AggregateType.
 */
export function createTestAggregateType(): AggregateType {
  return "trace";
}

/**
 * Common test constants.
 */
export const TEST_CONSTANTS = {
  BASE_TIMESTAMP: 1000000,
  AGGREGATE_ID: "test-aggregate-123",
  TENANT_ID_VALUE: "test-tenant",
  PROJECTION_NAME: "test-projection",
  PIPELINE_NAME: "test-pipeline",
  HANDLER_NAME: "test-handler",
  AGGREGATE_TYPE: "trace" as const satisfies AggregateType,
  EVENT_TYPE_1: TEST_EVENT_TYPES[0],
  EVENT_TYPE_2: TEST_EVENT_TYPES[1],
} as const;

/**
 * Sets up common test environment (fake timers, base timestamp).
 * Call this in beforeEach() hooks.
 */
export function setupTestEnvironment(): void {
  vi.useFakeTimers();
  vi.setSystemTime(TEST_CONSTANTS.BASE_TIMESTAMP);
}

/**
 * Cleans up test environment (restore real timers, clear mocks).
 * Call this in afterEach() hooks.
 */
export function cleanupTestEnvironment(): void {
  vi.useRealTimers();
  vi.restoreAllMocks();
}

/**
 * Creates a standard test context with common test values.
 * Returns an object with aggregateType, tenantId, and context.
 */
export function createTestContext() {
  const aggregateType = createTestAggregateType();
  const tenantId = createTestTenantId();
  const eventVersion = "2025-12-17";
  const context = createTestEventStoreReadContext(tenantId);
  return { aggregateType, tenantId, eventVersion, context };
}
