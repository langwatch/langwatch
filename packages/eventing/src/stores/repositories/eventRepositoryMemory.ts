import { createLogger } from "@langwatch/observability";

import { EventNotFoundError } from "../../services/errorHandling.ts";
import { compareOrdinal } from "../../utils/compareOrdinal.ts";
import { compareEventLogPagePositions, type EventLogPageCursor } from "../event-log-page-order.ts";
import {
  type EventEraseScope,
  eventEraseScope,
  isErasedBy,
  payloadStringsAt,
  type ResolvedEventEraseScope,
} from "../eventEraseScope.ts";
import { parseEventPayload } from "../eventStoreUtils.ts";
import type {
  EventKey,
  EventKeyHolder,
  EventLogProbe,
  EventOccurredAtWindow,
  EventKeyRecord,
  EventRecord,
  EventRepository,
} from "./eventRepository.types.ts";

const logger = createLogger("langwatch:event-sourcing:event-repository-memory");

export interface EventRepositoryMemoryOptions {
  /**
   * Duplicate inserts are operational diagnostics in a local process. Test
   * factories opt out so intentional duplicate assertions do not emit noise.
   */
  duplicateEventWarnings?: "enabled" | "disabled";
}

/**
 * In-memory `EventRepository`, keyed by tenantId:aggregateType:aggregateId.
 * NOT THREAD-SAFE — unsafe for concurrent access.
 */
export class EventRepositoryMemory implements EventRepository {
  // Partition by tenant + aggregateType + aggregateId
  private readonly eventsByKey = new Map<string, EventRecord[]>();
  private readonly warnOnDuplicateEvent: boolean;

  protected constructor(options: EventRepositoryMemoryOptions = {}) {
    this.warnOnDuplicateEvent = options.duplicateEventWarnings !== "disabled";
  }

  static createForTesting(): EventRepositoryMemory {
    return new EventRepositoryMemory({ duplicateEventWarnings: "disabled" });
  }

  static createForLocalDevelopment(): EventRepositoryMemory {
    return new EventRepositoryMemory({ duplicateEventWarnings: "enabled" });
  }

  async getEventRecord(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventId: string;
    occurredAt?: EventOccurredAtWindow;
  }): Promise<EventRecord> {
    const { occurredAt, ...stream } = request;
    const key = `${stream.tenantId}:${stream.aggregateType}:${stream.aggregateId}`;
    const record = this.eventsByKey
      .get(key)
      ?.find(
        (entry) =>
          entry.EventId === stream.eventId && withinOccurredAt({ record: entry, occurredAt }),
      );

    if (!record) {
      throw new EventNotFoundError(stream);
    }

    return { ...record };
  }

  async getEventRecords({
    tenantId,
    aggregateType,
    aggregateId,
    occurredAtFromMs,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]> {
    const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
    const records = this.eventsByKey.get(key) ?? [];
    // Mirror the ClickHouse lower-bound semantics so tests exercise the same
    // behaviour: keep events at/after the bound, plus events with an unknown
    // occurred time (EventOccurredAt 0 / null).
    const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
    const filtered = hasLowerBound
      ? records.filter(
          (record) => !record.EventOccurredAt || record.EventOccurredAt >= occurredAtFromMs,
        )
      : records;
    // Return a copy to prevent mutation
    return filtered.map((record) => ({ ...record }));
  }

  async findEventRecordsOfAggregates({
    aggregates,
    aggregateType,
  }: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventRecord[]> {
    const keys = new Set(
      aggregates.map(
        ({ tenantId, aggregateId }) => `${tenantId}:${aggregateType}:${String(aggregateId)}`,
      ),
    );
    return [...keys].flatMap((key) =>
      [...(this.eventsByKey.get(key) ?? [])]
        .toSorted((a, b) =>
          a.EventTimestamp === b.EventTimestamp
            ? compareOrdinal(a.EventId, b.EventId)
            : a.EventTimestamp - b.EventTimestamp,
        )
        .map((record) => ({ ...record })),
    );
  }

  async findEventKeysOfAggregates(request: {
    aggregates: readonly { tenantId: string; aggregateId: string }[];
    aggregateType: string;
  }): Promise<EventKeyRecord[]> {
    const records = await this.findEventRecordsOfAggregates(request);
    return records.map(({ AggregateId, EventId, IdempotencyKey, EventOccurredAt }) => ({
      AggregateId,
      EventId,
      IdempotencyKey,
      EventOccurredAt,
    }));
  }

  async findAggregateIdsOfTraces({
    tenantId,
    aggregateType,
    traceIdPath,
    traceIds,
    receivedAtFromMs,
  }: {
    tenantId: string;
    aggregateType: string;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }): Promise<string[]> {
    const prefix = `${tenantId}:${aggregateType}:`;
    const namesOne = (record: EventRecord) =>
      payloadStringsAt({
        payload: parseEventPayload(record.EventPayload),
        path: traceIdPath,
      }).some((traceId) => traceIds.includes(traceId));
    return [...this.eventsByKey]
      .filter(
        ([key, records]) =>
          key.startsWith(prefix) &&
          records.some(
            (record) => record.EventTimestamp >= (receivedAtFromMs ?? 0) && namesOne(record),
          ),
      )
      .map(([key]) => key.slice(prefix.length));
  }

  async eraseEventRecordsOfAggregates({
    tenantId,
    aggregateType,
    aggregateIds,
    ...scoped
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateIds: readonly string[];
  } & EventEraseScope): Promise<void> {
    const scope = eventEraseScope(scoped);
    for (const aggregateId of aggregateIds) {
      const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
      if (scope.kind === "aggregates") {
        this.eventsByKey.delete(key);
        continue;
      }
      const kept = (this.eventsByKey.get(key) ?? []).filter(
        (record) => !isInScope({ record, scope }),
      );
      this.eventsByKey.set(key, kept);
    }
  }

  async getEventRecordsUpTo(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]> {
    const { tenantId, aggregateType, aggregateId, upToTimestamp, upToEventId, occurredAtFromMs } =
      request;
    const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
    const records = this.eventsByKey.get(key) ?? [];

    // Mirrors the ClickHouse lower bound so a window that would drop events in
    // production drops them here too — otherwise a too-small window passes
    // every test and only fails against real data.
    const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;

    const filteredRecords = records.filter((record) => {
      // Records with an unknown occurred time are always kept, exactly as the
      // SQL does, so the bound can never drop one. Null and 0 are both
      // "unknown" here — the column is non-null in ClickHouse, but the memory
      // record type allows null.
      const droppedByLowerBound =
        hasLowerBound &&
        record.EventOccurredAt != null &&
        record.EventOccurredAt !== 0 &&
        record.EventOccurredAt < occurredAtFromMs;
      if (droppedByLowerBound) {
        return false;
      }
      if (record.EventTimestamp < upToTimestamp) {
        return true;
      }
      if (record.EventTimestamp === upToTimestamp && record.EventId <= upToEventId) {
        return true;
      }
      return false;
    });

    // Sort by timestamp then eventId to ensure consistent ordering. The id
    // tie-break is plain relational (byte-wise), never localeCompare: it must
    // order exactly like ClickHouse's `ORDER BY EventTimestamp, EventId` and
    // the shared cursor comparator, or a same-millisecond tie folds in a
    // different order in tests than in prod.
    const sortedRecords = [...filteredRecords].toSorted((a, b) => {
      if (a.EventTimestamp !== b.EventTimestamp) {
        return a.EventTimestamp - b.EventTimestamp;
      }
      return compareOrdinal(a.EventId, b.EventId);
    });

    // Return a copy to prevent mutation
    return sortedRecords.map((record) => ({ ...record }));
  }

  async getEventRecordsUpToPaged(request: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    upToTimestamp: number;
    upToEventId: string;
    after: EventLogPageCursor | undefined;
    limit: number;
    occurredAtFromMs?: number;
  }): Promise<EventRecord[]> {
    const {
      tenantId,
      aggregateType,
      aggregateId,
      upToTimestamp,
      upToEventId,
      after,
      limit,
      occurredAtFromMs,
    } = request;
    const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
    const records = this.eventsByKey.get(key) ?? [];

    const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;

    // Mirrors the ClickHouse lower bound; unknown occurred times are kept.
    const withinLowerBound = (record: EventRecord): boolean =>
      !hasLowerBound ||
      record.EventOccurredAt == null ||
      record.EventOccurredAt === 0 ||
      record.EventOccurredAt >= occurredAtFromMs;

    const withinUpperBound = (record: EventRecord): boolean =>
      record.EventTimestamp < upToTimestamp ||
      (record.EventTimestamp === upToTimestamp && record.EventId <= upToEventId);

    // Page order, as ClickHouse pages: the stored key, then arrival, then id.
    const positionOf = (record: EventRecord): EventLogPageCursor => ({
      idempotencyKey: record.IdempotencyKey,
      timestamp: record.EventTimestamp,
      eventId: record.EventId,
    });

    // Strict cursor: only records ordered AFTER it in page order.
    const afterCursor = (record: EventRecord): boolean =>
      !after || compareEventLogPagePositions(positionOf(record), after) > 0;

    const filtered = records.filter(
      (record) => withinLowerBound(record) && withinUpperBound(record) && afterCursor(record),
    );

    // The cursor's own comparison, so its boundary and the page's agree.
    const sorted = [...filtered].toSorted((a, b) =>
      compareEventLogPagePositions(positionOf(a), positionOf(b)),
    );

    return sorted.slice(0, limit).map((record) => ({ ...record }));
  }

  async countEventRecords({
    tenantId,
    aggregateType,
    aggregateId,
    beforeTimestamp,
    beforeEventId,
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    beforeTimestamp: number;
    beforeEventId: string;
  }): Promise<number> {
    const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
    const records = this.eventsByKey.get(key) ?? [];

    // Filter: (timestamp < beforeTs) OR (timestamp === beforeTs AND id < beforeId)
    return records.filter((record) => {
      if (record.EventTimestamp < beforeTimestamp) {
        return true;
      }
      if (record.EventTimestamp === beforeTimestamp && record.EventId < beforeEventId) {
        return true;
      }
      return false;
    }).length;
  }

  async probeEventRecordsBefore({
    tenantId,
    aggregateType,
    aggregateId,
    eventTimestamp,
    eventId,
    occurredAtFromMs,
    ignoreEventIds = [],
  }: {
    tenantId: string;
    aggregateType: string;
    aggregateId: string;
    eventTimestamp: number;
    eventId: string;
    occurredAtFromMs?: number;
    ignoreEventIds?: readonly string[];
  }): Promise<EventLogProbe> {
    const key = `${tenantId}:${aggregateType}:${String(aggregateId)}`;
    const hasLowerBound = typeof occurredAtFromMs === "number" && occurredAtFromMs > 0;
    // The same lower bound as the ClickHouse probe; an unknown occurred time stays in.
    const records = (this.eventsByKey.get(key) ?? []).filter(
      (record) =>
        !hasLowerBound || !record.EventOccurredAt || record.EventOccurredAt >= occurredAtFromMs,
    );
    return {
      hasEvent: records.some((record) => record.EventId === eventId),
      hasEarlierEvents: records.some(
        (record) =>
          record.EventId !== eventId &&
          !ignoreEventIds.includes(record.EventId) &&
          (record.EventTimestamp < eventTimestamp ||
            (record.EventTimestamp === eventTimestamp && record.EventId < eventId)),
      ),
    };
  }

  async findFirstKeyHolders({
    tenantId,
    aggregateType,
    keys,
    occurredAtFromMs = 0,
  }: {
    tenantId: string;
    aggregateType: string;
    keys: readonly EventKey[];
    occurredAtFromMs?: number;
  }): Promise<EventKeyHolder[]> {
    return keys.flatMap(({ aggregateId, idempotencyKey }) => {
      const [first] = (this.eventsByKey.get(`${tenantId}:${aggregateType}:${aggregateId}`) ?? [])
        .filter(
          (record) =>
            record.IdempotencyKey === idempotencyKey &&
            (!record.EventOccurredAt || record.EventOccurredAt >= occurredAtFromMs),
        )
        .toSorted(
          (a, b) => a.EventTimestamp - b.EventTimestamp || compareOrdinal(a.EventId, b.EventId),
        );
      return first
        ? [
            {
              aggregateId,
              idempotencyKey,
              eventId: first.EventId,
              eventTimestamp: first.EventTimestamp,
            },
          ]
        : [];
    });
  }

  async insertEventRecords(records: EventRecord[]): Promise<void> {
    if (records.length === 0) {
      return;
    }

    for (const record of records) {
      const key = `${record.TenantId}:${record.AggregateType}:${String(record.AggregateId)}`;
      const aggregateEvents = this.eventsByKey.get(key) ?? [];

      // Prevent duplicates by checking if event with same ID already exists
      const alreadyExists = aggregateEvents.some((e) => e.EventId === record.EventId);
      if (alreadyExists) {
        // Log duplicate attempt for observability
        if (this.warnOnDuplicateEvent) {
          logger.warn(
            {
              eventId: record.EventId,
              aggregateId: record.AggregateId,
              tenantId: record.TenantId,
            },
            "Duplicate event detected and skipped",
          );
        }
        continue;
      }

      // Deep clone to prevent mutation
      aggregateEvents.push({
        ...record,
        EventPayload:
          typeof record.EventPayload === "object" && record.EventPayload !== null
            ? JSON.parse(JSON.stringify(record.EventPayload))
            : record.EventPayload,
      });
      this.eventsByKey.set(key, aggregateEvents);
    }
  }
}

/** The ClickHouse predicate's twin: a row with no occurred time is always kept. */
function withinOccurredAt({
  record,
  occurredAt,
}: {
  record: EventRecord;
  occurredAt: EventOccurredAtWindow | undefined;
}): boolean {
  const recorded = record.EventOccurredAt;
  if (occurredAt === undefined || recorded === null || recorded === 0) return true;
  return recorded >= occurredAt.fromMs && recorded <= occurredAt.toMs;
}

/** Whether a trace- or id-scoped erase deletes this record, matched as ClickHouse does. */
function isInScope({
  record,
  scope,
}: {
  record: EventRecord;
  scope: Exclude<ResolvedEventEraseScope, { kind: "aggregates" }>;
}): boolean {
  // An erase by id reads no payload, so a record whose payload cannot be parsed stops none.
  if (scope.kind === "events") return scope.eventIds.includes(record.EventId);
  return isErasedBy({
    scope,
    eventId: record.EventId,
    payload: parseEventPayload(record.EventPayload),
  });
}
