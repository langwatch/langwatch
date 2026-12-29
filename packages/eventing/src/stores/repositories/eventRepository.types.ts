import type { EventLogPageCursor } from "../event-log-page-order.ts";
import type { EventEraseScope } from "../eventEraseScope.ts";

/**
 * Event record format used by repositories for data storage.
 * This is the raw format stored in the database/memory.
 */
export interface EventRecord {
  TenantId: string;
  AggregateType: string;
  AggregateId: string;
  EventId: string;
  EventTimestamp: number;
  EventOccurredAt: number | null;
  EventType: string;
  EventVersion: string;
  EventPayload: unknown;
  ProcessingTraceparent: string;
  IdempotencyKey: string;
  _retention_days?: number;
}

/** What names one stored record in its aggregate. */
export type EventKeyRecord = Pick<
  EventRecord,
  "AggregateId" | "EventId" | "IdempotencyKey" | "EventOccurredAt"
>;

/** Inclusive EventOccurredAt bounds, in epoch milliseconds. */
export interface EventOccurredAtWindow {
  fromMs: number;
  toMs: number;
}

/**
 * What one replica of the event log shows about an aggregate around one of its events: whether
 * it holds that event, and whether it holds any event the log accepted before it.
 */
export interface EventLogProbe {
  hasEvent: boolean;
  hasEarlierEvents: boolean;
}

/** One idempotency key of one aggregate, as the log orders it. */
export interface EventKey {
  aggregateId: string;
  idempotencyKey: string;
}

/** The event the log accepted first under a key: its id, and when it was accepted. */
export interface EventKeyHolder extends EventKey {
  eventId: string;
  eventTimestamp: number;
}

/**
 * Repository interface for event data access: raw CRUD operations without
 * business logic. Validation, transformation and deduplication belong to the
 * store layer that uses this repository.
 */
export interface EventRepository {
  /**
   * Reads one durable event inside its tenant-bound aggregate stream.
   * `event_log` event ids are immutable, but the full stream key is still
   * required — never turn an event id into a cross-tenant lookup or an unbounded scan.
   */
  getEventRecord(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventId: string;
    /** Partition-pruning bound on EventOccurredAt; a row with no occurred time always matches. */
    occurredAt?: EventOccurredAtWindow;
  }): Promise<EventRecord>;

  /**
   * Retrieves event records; occurredAtFromMs is partition-pruning only, must not
   * change result set for correctly-classified aggregates.
   */
  getEventRecords(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    occurredAtFromMs?: number;
    /** Leaves out what a delete the server has not finished yet names, as after an erasure. */
    shouldApplyDeletes?: boolean;
  }): Promise<EventRecord[]>;

  /**
   * Every record of many aggregates of one type in one read, in log order per aggregate; a
   * record whose tenant and aggregate pair was not asked for is never answered.
   */
  findEventRecordsOfAggregates(request: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventRecord[]>;

  /** What names each of the same records, without reading a payload. */
  findEventKeysOfAggregates(request: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventKeyRecord[]>;

  /**
   * The ids of one tenant's aggregates of one type with a record whose payload names one of
   * `traceIds` at `traceIdPath`, each once (ADR-217 §12). Optional, as the erase below is.
   */
  findAggregateIdsOfTraces?: (request: {
    tenantId: string;
    aggregateType: string;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }) => Promise<string[]>;

  /**
   * Deletes every record of the named aggregates of one type on one tenant, for a GDPR erasure
   * (ADR-217), and waits for the delete. Optional: a store without it refuses an erase by name.
   */
  eraseEventRecordsOfAggregates?: (
    request: {
      tenantId: string;
      aggregateType: string;
      aggregateIds: readonly string[];
    } & EventEraseScope,
  ) => Promise<void>;

  /**
   * Retrieves event records up to a specific event; occurredAtFromMs prunes
   * partitions. Filters by timestamp and eventId.
   */
  getEventRecordsUpTo(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]>;

  /**
   * Cursor-paginated variant; streams history page-by-page for large aggregates.
   * Optional: callers detect absence and fall back to getEventRecordsUpTo. Pages come in
   * key order, not time order (see EventLogPageCursor).
   */
  getEventRecordsUpToPaged?: (request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    after: EventLogPageCursor | undefined;
    limit: number;
    /** Partition-pruning lower bound — see {@link EventRepository.getEventRecordsUpTo}. */
    occurredAtFromMs?: number;
  }) => Promise<EventRecord[]>;

  /**
   * Counts event records that come before a given event.
   * Returns raw count without validation.
   */
  countEventRecords(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    beforeTimestamp: number;
    beforeEventId: string;
  }): Promise<number>;

  /**
   * Whether the log holds an event and any event accepted before it, without reading either:
   * each answer stops at its first row. `occurredAtFromMs` only prunes partitions.
   */
  probeEventRecordsBefore(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventTimestamp: number;
    eventId: string;
    occurredAtFromMs?: number;
    ignoreEventIds?: readonly string[];
  }): Promise<EventLogProbe>;

  /**
   * The first event the log accepted under each of these keys, from keys alone: no payload is
   * read. A key the log does not hold is left out. `occurredAtFromMs` only prunes partitions.
   */
  findFirstKeyHolders(request: {
    tenantId: string;
    aggregateType: string;
    keys: readonly EventKey[];
    occurredAtFromMs?: number;
  }): Promise<EventKeyHolder[]>;

  /**
   * Inserts event records into storage.
   * Does not validate or transform records.
   */
  insertEventRecords(records: EventRecord[]): Promise<void>;
}
