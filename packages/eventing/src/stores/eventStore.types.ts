import { z } from "zod";

import type { AggregateType } from "../domain/aggregateType.ts";
import { type TenantId, TenantIdSchema } from "../domain/tenantId.ts";
import type { Event } from "../domain/types.ts";
import type { EventLogPageCursor } from "./event-log-page-order.ts";
import type { EventEraseScope } from "./eventEraseScope.ts";
import type { EventKeyHolder, EventLogProbe } from "./repositories/eventRepository.types.ts";

/**
 * Event store read context; tenantId is REQUIRED for tenant isolation.
 */
export const EventStoreReadContextSchema = z.object({
  /**
   * Tenant identifier for multi-tenant systems.
   * REQUIRED - all operations must be scoped to a specific tenant for security.
   */
  tenantId: TenantIdSchema,
  /**
   * Additional metadata for the read operation.
   * Should not be used to bypass security checks.
   */
  metadata: z.record(z.string(), z.unknown()).optional(),
  /**
   * Raw/implementation-specific context.
   * Use with caution - should not bypass security or validation.
   */
  raw: z.record(z.string(), z.unknown()).optional(),
});

export interface EventStoreReadContext<_EventType extends Event = Event> {
  /**
   * Tenant identifier for multi-tenant systems.
   * REQUIRED - all operations must be scoped to a specific tenant for security.
   */
  tenantId: TenantId;
  /**
   * Additional metadata for the read operation.
   * Should not be used to bypass security checks.
   */
  metadata?: Record<string, unknown>;
  /**
   * Raw/implementation-specific context.
   * Use with caution - should not bypass security or validation.
   */
  raw?: Record<string, unknown>;
  /**
   * Which delivery of the job carrying this read is being processed: 1 for a
   * fresh delivery, higher for a retry of a chain that has not acked. Absent
   * outside the queue, e.g. during replay.
   */
  deliveryAttempt?: number;
  /**
   * True when this is a later sub-batch of the same locked dispatch, an
   * earlier one already committed (GroupQueue bisection). A fold commit must
   * EXTEND the applied-event-id set, not replace it, or a retry re-applies ids (#6578).
   */
  isDeliveryContinuation?: boolean;
}

/** Required boundary for one immutable event-log read. */
export interface EventStoreEventReadInput {
  eventId: string;
  tenantId: TenantId;
  aggregateType: AggregateType;
  aggregateId: string;
}

/** One aggregate's stream key under its tenant. */
export interface EventStoreAggregateKey {
  tenantId: TenantId;
  aggregateId: string;
}

/** What names one stored event, without its data. */
export interface StoredEventKey {
  aggregateId: string;
  id: string;
  idempotencyKey?: string | undefined;
  /** 0 where the log holds no occurred time. */
  occurredAt: number;
}

/**
 * Read-only event store; enforces tenant isolation and returns readonly arrays.
 */
export interface ReadOnlyEventStore<EventType extends Event = Event> {
  /**
   * Reads one immutable event inside a tenant-bound aggregate stream. The
   * stream boundary is mandatory: a missing event and a mismatched tenant or
   * stream both fail as not found, so this can't enumerate another tenant's log.
   */
  getEvent(input: EventStoreEventReadInput): Promise<EventType>;

  /**
   * Retrieves all events for an aggregate; optional anchorOccurredAtMs lets
   * time-local stores prune old partitions. Validates tenant isolation before queries.
   */
  getEvents(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    anchorOccurredAtMs?: number;
    /** Every copy sent under one idempotency key, not only the first. */
    everyCopy?: boolean;
    /** Leaves out what a delete the server has not finished yet names, as after an erasure. */
    shouldApplyDeletes?: boolean;
  }): Promise<readonly EventType[]>;

  /**
   * Every event of many aggregates of one type in one read, each aggregate's oldest first and
   * deduplicated as getEvents does. Validates every tenant; the tenants must share one server.
   */
  findEventsOfAggregates(request: {
    aggregates: readonly EventStoreAggregateKey[];
    aggregateType: AggregateType;
  }): Promise<readonly EventType[]>;

  /**
   * What names every event of many aggregates of one type, every copy under one key too,
   * without reading their data. Validates every tenant; the tenants must share one server.
   */
  findEventKeysOfAggregates(request: {
    aggregates: readonly EventStoreAggregateKey[];
    aggregateType: AggregateType;
  }): Promise<readonly StoredEventKey[]>;

  /**
   * Retrieves events with explicit occurred-at lower bound; caller must provide sufficient
   * safety margin. Validates tenantId like getEvents.
   */
  getEventsOccurredSince(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    occurredAtFromMs: number;
  }): Promise<readonly EventType[]>;

  /**
   * Retrieves events up to and including a specific event; validates tenant isolation.
   */
  getEventsUpTo(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    upToEvent: EventType;
    /** Every copy sent under one idempotency key, not only the first. */
    everyCopy?: boolean;
  }): Promise<readonly EventType[]>;

  /**
   * Cursor-paginated getEventsUpTo for large histories; callers fall back to getEventsUpTo
   * when it is absent. Pages come in key order, not time order (see EventLogPageCursor), so
   * only order-insensitive folds may use it.
   */
  getEventsUpToPaged?(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    upToEvent: EventType;
    after: EventLogPageCursor | undefined;
    limit: number;
  }): Promise<readonly EventType[]>;

  /**
   * Counts events before a given event; should use efficient COUNT with indexes for
   * performance. Validates tenantId for security.
   */
  countEventsBefore(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    beforeTimestamp: number;
    beforeEventId: string;
  }): Promise<number>;

  /**
   * Whether the log, as the replica answering sees it, holds `event` and any event accepted
   * before it: two existence checks, no rows read. Optional: a fold without it keeps replaying
   * its history on a store miss. Validates tenantId like getEvents.
   */
  probeEventsBefore?(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    event: EventType;
    /** Events the caller already holds, never counted as earlier. */
    ignoreEventIds?: readonly string[];
  }): Promise<EventLogProbe>;

  /**
   * The first event the log holds under each of these events' idempotency keys, one read for all
   * of them and no payload. Events without a key are not asked for. Optional: a map without it
   * reads each aggregate's history instead. Validates tenantId like getEvents.
   */
  findFirstKeyHolders?(request: {
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    events: readonly EventType[];
  }): Promise<readonly EventKeyHolder[]>;
}

/**
 * Full event store with read and write capabilities; validates events and enforces
 * tenant isolation.
 */
export interface EventStore<EventType extends Event = Event> extends ReadOnlyEventStore<EventType> {
  /**
   * Stores events atomically; validates and verifies tenant ownership before storage.
   */
  storeEvents(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
    aggregateType: AggregateType,
  ): Promise<void>;

  /**
   * The ids of one tenant's aggregates of one type with an event naming one of `traceIds` at
   * `traceIdPath`, each once (ADR-217 §12). Optional: a store without it refuses by name.
   */
  findAggregateIdsOfTraces?(request: {
    tenantId: string;
    aggregateType: AggregateType;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }): Promise<readonly string[]>;

  /**
   * Deletes every event of the named aggregates of one type on one tenant (GDPR, ADR-217) and
   * waits for it. Optional: a store whose log cannot erase leaves it out.
   */
  eraseAggregates?(
    request: {
      tenantId: string;
      aggregateType: AggregateType;
      aggregateIds: readonly string[];
    } & EventEraseScope,
  ): Promise<void>;
}
