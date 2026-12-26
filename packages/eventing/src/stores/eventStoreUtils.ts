import { nowEpochMs, toEpochMs } from "@langwatch/time";

import type { AggregateType } from "../domain/aggregateType.ts";
import { createTenantId } from "../domain/tenantId.ts";
import type { Event } from "../domain/types.ts";
import {
  ErrorCategory,
  SecurityError,
  StoreError,
  ValidationError,
} from "../services/errorHandling.ts";
import type { EventStoreReadContext } from "./eventStore.types.ts";
import type { EventRecord } from "./repositories/eventRepository.types.ts";

/**
 * Transforms an EventRecord from storage into a domain Event.
 */
export function recordToEvent<EventType extends Event>(
  record: EventRecord,
  aggregateId: string,
): EventType {
  let timestampMs: number;
  if (typeof record.EventTimestamp === "number" && !Number.isNaN(record.EventTimestamp)) {
    timestampMs = record.EventTimestamp;
  } else if (typeof record.EventTimestamp === "string") {
    const parsed = toEpochMs(record.EventTimestamp);
    timestampMs = Number.isNaN(parsed) ? nowEpochMs() : parsed;
  } else {
    timestampMs = nowEpochMs();
  }

  const payload = parseEventPayload(record.EventPayload);

  const event = {
    id: record.EventId,
    aggregateId: aggregateId,
    aggregateType: record.AggregateType as AggregateType,
    tenantId: createTenantId(record.TenantId),
    createdAt: timestampMs,
    occurredAt:
      record.EventOccurredAt != null && record.EventOccurredAt > 0
        ? record.EventOccurredAt
        : timestampMs,
    type: record.EventType as EventType["type"],
    version: record.EventVersion,
    data: payload,
    ...(record.ProcessingTraceparent && {
      metadata: {
        processingTraceparent: record.ProcessingTraceparent,
      },
    }),
    ...(record.IdempotencyKey && { idempotencyKey: record.IdempotencyKey }),
  } satisfies Event;

  return event as EventType;
}

/**
 * Transforms a domain Event into an EventRecord for storage.
 */
export function eventToRecord<EventType extends Event>(event: EventType): EventRecord {
  return {
    TenantId: String(event.tenantId),
    AggregateType: event.aggregateType,
    AggregateId: String(event.aggregateId),
    EventId: event.id,
    EventTimestamp: event.createdAt,
    EventOccurredAt: event.occurredAt,
    EventType: event.type,
    EventVersion: event.version,
    EventPayload: event.data ?? {},
    ProcessingTraceparent: event.metadata?.processingTraceparent ?? "",
    IdempotencyKey: event.idempotencyKey || event.id,
  };
}

/**
 * Parses raw EventPayload from storage: JSON strings, already-parsed objects,
 * empty strings (→ null). Throws StoreError for anything else malformed.
 */
export function parseEventPayload(rawPayload: unknown): unknown {
  if (typeof rawPayload === "string") {
    if (rawPayload.length === 0) {
      return null;
    }
    try {
      return JSON.parse(rawPayload);
    } catch (error) {
      throw new StoreError({
        operation: "parsePayload",
        store: "EventStore",
        message: `Failed to parse EventPayload JSON: ${error instanceof Error ? error.message : String(error)}`,
        category: ErrorCategory.CRITICAL,
        context: { rawPayloadLength: rawPayload.length },
      });
    }
  } else if (typeof rawPayload === "object") {
    return rawPayload;
  } else {
    throw new StoreError({
      operation: "parsePayload",
      store: "EventStore",
      message: `EventPayload is not a string or object, it is of type ${typeof rawPayload}`,
      category: ErrorCategory.CRITICAL,
      context: { rawPayloadType: typeof rawPayload },
    });
  }
}

/**
 * Deduplicates events by Event ID and IdempotencyKey, keeping the first occurrence. Legacy
 * events without idempotencyKey, and every event under `everyCopy`, are only deduped by EventId.
 */
export function deduplicateEvents<EventType extends Event>(
  events: EventType[],
  { everyCopy = false }: { everyCopy?: boolean } = {},
): EventType[] {
  const seenEventIds = new Set<string>();
  const seenIdempotencyKeys = new Set<string>();
  return events.filter((event) => {
    // Check idempotencyKey first (handles retries with different EventIds)
    if (event.idempotencyKey && !everyCopy) {
      if (seenIdempotencyKeys.has(event.idempotencyKey)) return false;
      seenIdempotencyKeys.add(event.idempotencyKey);
    }
    // Also check EventId for backward compatibility
    if (!event.id) return true;
    if (seenEventIds.has(event.id)) return false;
    seenEventIds.add(event.id);
    return true;
  });
}

/**
 * A page read's records as events, grouped per tenant stream and each stream deduplicated after
 * `prepare` (a store's post-processing; none by default).
 */
export function streamEventsOfRecords<EventType extends Event>({
  records,
  prepare = (events) => events,
}: {
  records: readonly EventRecord[];
  prepare?: (events: EventType[]) => EventType[];
}): EventType[] {
  const byStream = new Map<string, EventType[]>();
  for (const record of records) {
    const key = `${record.TenantId}\n${record.AggregateId}`;
    const events = byStream.get(key) ?? [];
    events.push(recordToEvent<EventType>(record, record.AggregateId));
    byStream.set(key, events);
  }
  return [...byStream.values()].flatMap((events) => deduplicateEvents(prepare(events)));
}

/**
 * Validates that an event's tenantId matches the context tenantId.
 * Throws SecurityError with generic message (no tenant IDs in error text).
 */
export function validateEventTenant<EventType extends Event>(
  event: EventType,
  context: EventStoreReadContext<EventType>,
  index: number,
): void {
  const eventTenantId = event.tenantId;
  if (!eventTenantId) {
    throw new SecurityError({
      operation: "validateEventTenant",
      message: `Event at index ${index} has no tenantId`,
      tenantId: void 0,
      context: { index },
    });
  }
  if (eventTenantId !== context.tenantId) {
    throw new SecurityError({
      operation: "validateEventTenant",
      message: `Event at index ${index} has a tenantId that does not match the context`,
      tenantId: void 0,
      context: { index },
    });
  }
}

/**
 * Validates that an event's aggregateType matches the expected type.
 */
export function validateEventAggregateType<EventType extends Event>(
  event: EventType,
  aggregateType: AggregateType,
  index: number,
): void {
  if (event.aggregateType !== aggregateType) {
    throw new ValidationError({
      reason: `Event at index ${index} has aggregate type '${event.aggregateType}' that does not match pipeline aggregate type '${aggregateType}'`,
      field: "aggregateType",
      value: event.aggregateType,
      context: { index, expectedAggregateType: aggregateType },
    });
  }
}
