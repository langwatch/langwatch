import type { AggregateType } from "../domain/aggregateType.ts";
import type { Event } from "../domain/types.ts";
import { ConfigurationError, ValidationError } from "../services/errorHandling.ts";
import { EventUtils } from "../utils/event.utils.ts";
import type { EventLogPageCursor } from "./event-log-page-order.ts";
import {
  type EventEraseScope,
  erasesNothing,
  eventEraseScope,
  eventEraseScopeFields,
} from "./eventEraseScope.ts";
import { readEventRecord } from "./eventReadSeat.ts";
import type {
  EventStore as BaseEventStore,
  EventStoreAggregateKey,
  StoredEventKey,
  EventStoreEventReadInput,
  EventStoreReadContext,
} from "./eventStore.types.ts";
import {
  deduplicateEvents,
  eventToRecord,
  recordToEvent,
  streamEventsOfRecords,
  validateEventAggregateType,
  validateEventTenant,
} from "./eventStoreUtils.ts";
import { rehydrationLowerBoundMs } from "./rehydrationWindow.ts";
import type {
  EventKeyHolder,
  EventLogProbe,
  EventRecord,
  EventRepository,
} from "./repositories/eventRepository.types.ts";

/**
 * Abstract base with template-method skeleton; subclasses customize via hooks like
 * postProcessEvents, instrument, logError, and onStoreSuccess.
 */
export abstract class AbstractEventStore<
  EventType extends Event = Event,
> implements BaseEventStore<EventType> {
  constructor(protected readonly repository: EventRepository) {}

  // ---------------------------------------------------------------------------
  // Hook methods – override in subclasses to customize behavior
  // ---------------------------------------------------------------------------

  /**
   * Transforms events before deduplication (after recordToEvent mapping).
   * Default: identity. Memory override sorts by timestamp + deep clones, so
   * dedup keeps the earliest of any duplicates.
   */
  protected postProcessEvents(events: EventType[]): EventType[] {
    return events;
  }

  /**
   * Wraps an operation in an instrumentation span.
   * Default: executes the function directly without instrumentation.
   * ClickHouse override: wraps with OpenTelemetry tracer.
   */
  protected async instrument<T>(
    _name: string,
    _attributes: Record<string, string | number>,
    fn: () => Promise<T>,
  ): Promise<T> {
    return fn();
  }

  /**
   * Logs an error with structured context.
   * Default: no-op.
   * ClickHouse override: structured logger call.
   */
  protected logError(_name: string, _context: Record<string, unknown>, _error: unknown): void {
    // no-op by default
  }

  /**
   * Logs a warning with structured context.
   * Default: no-op.
   * ClickHouse override: structured logger call.
   */
  protected logWarning(_name: string, _context: Record<string, unknown>, _message: string): void {
    // no-op by default
  }

  /**
   * Called after events are successfully stored.
   * Default: no-op.
   * ClickHouse override: logs info with tenant/counts.
   */
  protected onStoreSuccess(
    _context: EventStoreReadContext<EventType>,
    _events: readonly EventType[],
  ): void {
    // no-op by default
  }

  /**
   * Enrichment hook; ClickHouse override stamps _retention_days from tenant policy.
   */
  protected async enrichRecordsForStorage(
    records: EventRecord[],
    _context: EventStoreReadContext<EventType>,
  ): Promise<EventRecord[]> {
    return records;
  }

  // ---------------------------------------------------------------------------
  // Concrete template methods
  // ---------------------------------------------------------------------------

  /**
   * Empty aggregate ID is a caller bug; reading it seeks the empty-id key range and crashes
   * production. Short-circuit to an empty stream instead.
   */
  private hasMissingAggregateId(aggregateId: string): boolean {
    return String(aggregateId).trim().length === 0;
  }

  async getEvent(input: EventStoreEventReadInput): Promise<EventType> {
    const operation = `${this.constructor.name}.getEvent`;
    const { eventId, tenantId, aggregateType, aggregateId } = input;
    const context = { tenantId };
    EventUtils.validateTenantId(context, operation);

    if (eventId.trim().length === 0 || this.hasMissingAggregateId(aggregateId)) {
      throw new ValidationError({
        reason: "An event read requires a non-empty eventId and aggregateId",
        field: "eventId",
        value: eventId,
      });
    }

    return this.instrument(
      operation,
      {
        "aggregate.id": aggregateId,
        "aggregate.type": aggregateType,
        "event.id": eventId,
        "tenant.id": context.tenantId,
      },
      async () => {
        const record = await readEventRecord({
          repository: this.repository,
          tenantId: context.tenantId,
          aggregateType,
          aggregateId,
          eventId,
        });

        return recordToEvent<EventType>(record, aggregateId);
      },
    );
  }

  async getEvents({
    aggregateId,
    context,
    aggregateType,
    anchorOccurredAtMs,
    everyCopy,
    shouldApplyDeletes,
  }: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    anchorOccurredAtMs?: number;
    everyCopy?: boolean;
    shouldApplyDeletes?: boolean;
  }): Promise<readonly EventType[]> {
    // For time-local aggregate types, lower-bound the event_log scan to a
    // window around the triggering work's time so ClickHouse prunes old weekly
    // partitions instead of cold-scanning every partition on S3. Returns
    // undefined (unbounded scan) for long-lived aggregate types or when no
    // usable anchor time is available, so behaviour is unchanged there.
    return this.readEvents({
      operation: "getEvents",
      aggregateId,
      context,
      aggregateType,
      occurredAtFromMs: rehydrationLowerBoundMs(aggregateType, anchorOccurredAtMs),
      everyCopy,
      shouldApplyDeletes,
    });
  }

  async findEventsOfAggregates({
    aggregates,
    aggregateType,
  }: {
    aggregates: readonly EventStoreAggregateKey[];
    aggregateType: AggregateType;
  }): Promise<readonly EventType[]> {
    const label = `${this.constructor.name}.findEventsOfAggregates`;
    for (const { tenantId } of aggregates) EventUtils.validateTenantId({ tenantId }, label);
    const asked = aggregates.filter(({ aggregateId }) => !this.hasMissingAggregateId(aggregateId));
    if (asked.length === 0) return [];

    return this.instrument(
      label,
      { "aggregate.type": aggregateType, "aggregate.count": asked.length },
      async () => {
        try {
          const records = await this.repository.findEventRecordsOfAggregates({
            aggregates: asked,
            aggregateType,
          });
          return streamEventsOfRecords<EventType>({
            records,
            prepare: (events) => this.postProcessEvents(events),
          });
        } catch (error) {
          this.logError(label, { aggregateType, aggregateCount: asked.length }, error);
          throw error;
        }
      },
    );
  }

  async findEventKeysOfAggregates({
    aggregates,
    aggregateType,
  }: {
    aggregates: readonly EventStoreAggregateKey[];
    aggregateType: AggregateType;
  }): Promise<readonly StoredEventKey[]> {
    const label = `${this.constructor.name}.findEventKeysOfAggregates`;
    for (const { tenantId } of aggregates) EventUtils.validateTenantId({ tenantId }, label);
    const asked = aggregates.filter(({ aggregateId }) => !this.hasMissingAggregateId(aggregateId));
    if (asked.length === 0) return [];
    return this.instrument(
      label,
      { "aggregate.type": aggregateType, "aggregate.count": asked.length },
      async () => {
        const records = await this.repository.findEventKeysOfAggregates({
          aggregates: asked,
          aggregateType,
        });
        return records.map(({ AggregateId, EventId, IdempotencyKey, EventOccurredAt }) => ({
          aggregateId: AggregateId,
          id: EventId,
          idempotencyKey: IdempotencyKey || undefined,
          occurredAt: EventOccurredAt ?? 0,
        }));
      },
    );
  }

  /**
   * Retrieves events with an explicit occurred-at lower bound; caller must provide sufficient
   * safety margin to avoid dropping delayed/replayed events.
   */
  async getEventsOccurredSince({
    aggregateId,
    context,
    aggregateType,
    occurredAtFromMs,
  }: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    occurredAtFromMs: number;
  }): Promise<readonly EventType[]> {
    return this.readEvents({
      operation: "getEventsOccurredSince",
      aggregateId,
      context,
      aggregateType,
      occurredAtFromMs,
    });
  }

  private async readEvents({
    operation,
    aggregateId,
    context,
    aggregateType,
    occurredAtFromMs,
    everyCopy,
    shouldApplyDeletes,
  }: {
    operation: "getEvents" | "getEventsOccurredSince";
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    occurredAtFromMs: number | undefined;
    everyCopy?: boolean;
    shouldApplyDeletes?: boolean;
  }): Promise<readonly EventType[]> {
    const label = `${this.constructor.name}.${operation}`;
    EventUtils.validateTenantId(context, label);

    if (this.hasMissingAggregateId(aggregateId)) {
      this.logWarning(
        label,
        { tenantId: context.tenantId, aggregateType },
        "Skipped event_log read for an empty aggregateId (would scan the whole empty-id key range); returning no events",
      );
      return [];
    }

    return this.instrument(
      label,
      {
        "aggregate.id": String(aggregateId),
        "tenant.id": context.tenantId,
        "aggregate.type": aggregateType,
      },
      async () => {
        try {
          const records = await this.repository.getEventRecords({
            tenantId: context.tenantId,
            aggregateType,
            aggregateId,
            occurredAtFromMs,
            shouldApplyDeletes,
          });

          const events = records.map((record) => recordToEvent<EventType>(record, aggregateId));

          const processed = this.postProcessEvents(events);
          return deduplicateEvents(processed, { everyCopy });
        } catch (error) {
          this.logError(
            label,
            {
              aggregateId: String(aggregateId),
              tenantId: context.tenantId,
              aggregateType,
            },
            error,
          );
          throw error;
        }
      },
    );
  }

  async getEventsUpTo({
    aggregateId,
    context,
    aggregateType,
    upToEvent,
    everyCopy,
  }: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    upToEvent: EventType;
    everyCopy?: boolean;
  }): Promise<readonly EventType[]> {
    EventUtils.validateTenantId(context, `${this.constructor.name}.getEventsUpTo`);

    if (this.hasMissingAggregateId(aggregateId)) {
      this.logWarning(
        `${this.constructor.name}.getEventsUpTo`,
        { tenantId: context.tenantId, aggregateType },
        "Skipped event_log read for an empty aggregateId (would scan the whole empty-id key range); returning no events",
      );
      return [];
    }

    return this.instrument(
      `${this.constructor.name}.getEventsUpTo`,
      {
        "aggregate.id": String(aggregateId),
        "tenant.id": context.tenantId,
        "aggregate.type": aggregateType,
        "up_to.event_id": upToEvent.id,
        "up_to.timestamp": upToEvent.createdAt,
      },
      async () => {
        try {
          const records = await this.repository.getEventRecordsUpTo({
            tenantId: context.tenantId,
            aggregateType,
            aggregateId,
            upToTimestamp: upToEvent.createdAt,
            upToEventId: upToEvent.id,
            // Anchor on the triggering event's own occurred time. For a
            // time-local aggregate every sibling event falls inside its
            // lifetime, so a 45-day window can't exclude one.
            // `rehydrationLowerBoundMs` returns undefined for long-lived types.
            occurredAtFromMs: rehydrationLowerBoundMs(aggregateType, upToEvent.occurredAt),
          });

          const events = records.map((record) => recordToEvent<EventType>(record, aggregateId));

          const processed = this.postProcessEvents(events);
          return deduplicateEvents(processed, { everyCopy });
        } catch (error) {
          this.logError(
            `${this.constructor.name}.getEventsUpTo`,
            {
              aggregateId: String(aggregateId),
              tenantId: context.tenantId,
              aggregateType,
              upToEventId: upToEvent.id,
              upToTimestamp: upToEvent.createdAt,
            },
            error,
          );
          throw error;
        }
      },
    );
  }

  async getEventsUpToPaged(request: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    upToEvent: EventType;
    after: EventLogPageCursor | undefined;
    limit: number;
  }): Promise<readonly EventType[]> {
    const { aggregateId, context, aggregateType } = request;
    EventUtils.validateTenantId(context, `${this.constructor.name}.getEventsUpToPaged`);

    if (this.hasMissingAggregateId(aggregateId)) {
      this.logWarning(
        `${this.constructor.name}.getEventsUpToPaged`,
        { tenantId: context.tenantId, aggregateType },
        "Skipped event_log read for an empty aggregateId (would scan the whole empty-id key range); returning no events",
      );
      return [];
    }

    const pagedRead = this.repository.getEventRecordsUpToPaged;
    if (!pagedRead) {
      throw new Error(
        `${this.constructor.name}: the event repository does not implement getEventRecordsUpToPaged; a paginated re-fold cannot be served`,
      );
    }

    return this.readEventsUpToPagedFromRepository(pagedRead, request);
  }

  /**
   * Instrumented repository call + row-to-event mapping for
   * {@link getEventsUpToPaged}, split out so the public method only carries
   * validation and capability-checking.
   */
  private async readEventsUpToPagedFromRepository(
    pagedRead: NonNullable<EventRepository["getEventRecordsUpToPaged"]>,
    request: {
      aggregateId: string;
      context: EventStoreReadContext<EventType>;
      aggregateType: AggregateType;
      upToEvent: EventType;
      after: EventLogPageCursor | undefined;
      limit: number;
    },
  ): Promise<readonly EventType[]> {
    const { aggregateId, context, aggregateType, upToEvent, after, limit } = request;
    return this.instrument(
      `${this.constructor.name}.getEventsUpToPaged`,
      {
        "aggregate.id": String(aggregateId),
        "tenant.id": context.tenantId,
        "aggregate.type": aggregateType,
        "up_to.event_id": upToEvent.id,
        "page.limit": limit,
      },
      async () => {
        try {
          const records = await pagedRead.call(this.repository, {
            tenantId: context.tenantId,
            aggregateType,
            aggregateId,
            upToTimestamp: upToEvent.createdAt,
            upToEventId: upToEvent.id,
            after,
            limit,
            // Same bound as the unpaged read. It matters MORE here: without it
            // every page re-opens every partition, so the cost is paid once per
            // page rather than once per re-fold.
            occurredAtFromMs: rehydrationLowerBoundMs(aggregateType, upToEvent.occurredAt),
          });

          const events = records.map((record) => recordToEvent<EventType>(record, aggregateId));

          // Do NOT dedup here: `deduplicateEvents` can drop the raw page's
          // last row (a retry sharing an idempotencyKey with an earlier row),
          // which would feed a stale cursor (re-reading forever) and make a
          // full page look short — mistaken for exhaustion. The caller's
          // cross-page `seen` set reproduces the same effect safely.
          return this.postProcessEvents(events);
        } catch (error) {
          this.logError(
            `${this.constructor.name}.getEventsUpToPaged`,
            {
              aggregateId: String(aggregateId),
              tenantId: context.tenantId,
              aggregateType,
              upToEventId: upToEvent.id,
              limit,
            },
            error,
          );
          throw error;
        }
      },
    );
  }

  async countEventsBefore({
    aggregateId,
    context,
    aggregateType,
    beforeTimestamp,
    beforeEventId,
  }: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    beforeTimestamp: number;
    beforeEventId: string;
  }): Promise<number> {
    EventUtils.validateTenantId(context, `${this.constructor.name}.countEventsBefore`);

    if (this.hasMissingAggregateId(aggregateId)) {
      this.logWarning(
        `${this.constructor.name}.countEventsBefore`,
        { tenantId: context.tenantId, aggregateType },
        "Skipped event_log count for an empty aggregateId (would scan the whole empty-id key range); returning 0",
      );
      return 0;
    }

    return this.instrument(
      `${this.constructor.name}.countEventsBefore`,
      {
        "aggregate.id": String(aggregateId),
        "tenant.id": context.tenantId,
        "aggregate.type": aggregateType,
        "before.timestamp": beforeTimestamp,
        "before.event_id": beforeEventId,
      },
      async () => {
        try {
          return await this.repository.countEventRecords({
            tenantId: context.tenantId,
            aggregateType,
            aggregateId,
            beforeTimestamp,
            beforeEventId,
          });
        } catch (error) {
          this.logError(
            `${this.constructor.name}.countEventsBefore`,
            {
              aggregateId: String(aggregateId),
              tenantId: context.tenantId,
              aggregateType,
              beforeTimestamp,
              beforeEventId,
            },
            error,
          );
          throw error;
        }
      },
    );
  }

  async probeEventsBefore({
    aggregateId,
    context,
    aggregateType,
    event,
    ignoreEventIds,
  }: {
    aggregateId: string;
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    event: EventType;
    ignoreEventIds?: readonly string[];
  }): Promise<EventLogProbe> {
    EventUtils.validateTenantId(context, `${this.constructor.name}.probeEventsBefore`);

    if (this.hasMissingAggregateId(aggregateId)) {
      this.logWarning(
        `${this.constructor.name}.probeEventsBefore`,
        { tenantId: context.tenantId, aggregateType },
        "Skipped event_log probe for an empty aggregateId (would scan the whole empty-id key range); reporting no events",
      );
      return { hasEvent: false, hasEarlierEvents: false };
    }

    return this.instrument(
      `${this.constructor.name}.probeEventsBefore`,
      {
        "aggregate.id": String(aggregateId),
        "tenant.id": context.tenantId,
        "aggregate.type": aggregateType,
        "probe.event_id": event.id,
        "probe.timestamp": event.createdAt,
      },
      async () => {
        try {
          return await this.repository.probeEventRecordsBefore({
            tenantId: context.tenantId,
            aggregateType,
            aggregateId,
            eventTimestamp: event.createdAt,
            eventId: event.id,
            // The same partition-pruning anchor the store-miss re-fold's history read takes.
            occurredAtFromMs: rehydrationLowerBoundMs(aggregateType, event.occurredAt),
            ignoreEventIds,
          });
        } catch (error) {
          this.logError(
            `${this.constructor.name}.probeEventsBefore`,
            {
              aggregateId: String(aggregateId),
              tenantId: context.tenantId,
              aggregateType,
              eventId: event.id,
              eventTimestamp: event.createdAt,
            },
            error,
          );
          throw error;
        }
      },
    );
  }

  async findFirstKeyHolders({
    context,
    aggregateType,
    events,
  }: {
    context: EventStoreReadContext<EventType>;
    aggregateType: AggregateType;
    events: readonly EventType[];
  }): Promise<readonly EventKeyHolder[]> {
    const label = `${this.constructor.name}.findFirstKeyHolders`;
    EventUtils.validateTenantId(context, label);
    const asked = events.filter(({ aggregateId }) => !this.hasMissingAggregateId(aggregateId));
    const keys = asked.flatMap(({ aggregateId, idempotencyKey }) =>
      idempotencyKey ? [{ aggregateId: String(aggregateId), idempotencyKey }] : [],
    );
    if (keys.length === 0) return [];
    // The lowest of the events' own partition-pruning anchors; one without any reads unbounded.
    const floors = asked.map(({ occurredAt }) =>
      rehydrationLowerBoundMs(aggregateType, occurredAt),
    );
    const bounded = floors.filter((floor) => floor !== undefined);
    return this.instrument(
      label,
      { "tenant.id": context.tenantId, "aggregate.type": aggregateType, "key.count": keys.length },
      async () => {
        try {
          return await this.repository.findFirstKeyHolders({
            tenantId: context.tenantId,
            aggregateType,
            keys,
            ...(bounded.length === floors.length ? { occurredAtFromMs: Math.min(...bounded) } : {}),
          });
        } catch (error) {
          this.logError(
            label,
            { tenantId: context.tenantId, aggregateType, keyCount: keys.length },
            error,
          );
          throw error;
        }
      },
    );
  }

  async findAggregateIdsOfTraces({
    tenantId,
    aggregateType,
    traceIdPath,
    traceIds,
    receivedAtFromMs,
  }: {
    tenantId: string;
    aggregateType: AggregateType;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }): Promise<readonly string[]> {
    const label = `${this.constructor.name}.findAggregateIdsOfTraces`;
    EventUtils.validateTenantId({ tenantId }, label);
    // The erase's own check: a path with no keys, or an empty one, is refused.
    if (erasesNothing(eventEraseScope({ traceIdPath, traceIds }))) return [];
    const find = this.repository.findAggregateIdsOfTraces;
    if (!find) {
      throw new ConfigurationError(label, "This event log cannot find aggregates by trace.", {
        aggregateType,
      });
    }
    return this.instrument(
      label,
      {
        "tenant.id": tenantId,
        "aggregate.type": aggregateType,
        "trace.count": traceIds.length,
      },
      async () => {
        try {
          return await find.call(this.repository, {
            tenantId,
            aggregateType,
            traceIdPath,
            traceIds,
            receivedAtFromMs,
          });
        } catch (error) {
          this.logError(label, { aggregateType, traceCount: traceIds.length }, error);
          throw error;
        }
      },
    );
  }

  async eraseAggregates({
    tenantId,
    aggregateType,
    aggregateIds,
    ...scoped
  }: {
    tenantId: string;
    aggregateType: AggregateType;
    aggregateIds: readonly string[];
  } & EventEraseScope): Promise<void> {
    const label = `${this.constructor.name}.eraseAggregates`;
    EventUtils.validateTenantId({ tenantId }, label);
    const scope = eventEraseScope(scoped);
    if (aggregateIds.length === 0 || erasesNothing(scope)) return;
    const erase = this.repository.eraseEventRecordsOfAggregates;
    if (!erase) {
      throw new ConfigurationError(label, "This event log cannot erase an aggregate's events.", {
        aggregateType,
      });
    }
    return this.instrument(
      label,
      {
        "tenant.id": tenantId,
        "aggregate.type": aggregateType,
        "aggregate.count": aggregateIds.length,
      },
      async () => {
        try {
          await erase.call(this.repository, {
            tenantId,
            aggregateType,
            aggregateIds,
            ...eventEraseScopeFields(scope),
          });
        } catch (error) {
          this.logError(label, { aggregateType, aggregateCount: aggregateIds.length }, error);
          throw error;
        }
      },
    );
  }

  async storeEvents(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
    aggregateType: AggregateType,
  ): Promise<void> {
    return this.instrument(
      `${this.constructor.name}.storeEvents`,
      {
        "tenant.id": context.tenantId,
        "event.count": events.length,
        "aggregate.type": aggregateType,
      },
      async () => {
        try {
          EventUtils.validateTenantId(context, `${this.constructor.name}.storeEvents`);

          if (events.length === 0) {
            return;
          }

          // Validate all events before storage
          for (let i = 0; i < events.length; i++) {
            const event = events[i];
            if (!event) {
              throw new ValidationError({
                reason: `Event at index ${i} is undefined`,
                field: "event",
                value: void 0,
                context: {
                  index: i,
                },
              });
            }
            validateEventTenant(event, context, i);
            validateEventAggregateType(event, aggregateType, i);
            if (!EventUtils.isValidEvent(event)) {
              throw new ValidationError({
                reason: `Invalid event at index ${i}: event must have id, aggregateId, timestamp, type, and data`,
                field: "event",
                value: event,
                context: { index: i },
              });
            }
          }

          // Transform events to records, then apply optional per-batch
          // enrichment (e.g. retention stamping) before handing to the repo.
          const baseRecords = events.map((event) => eventToRecord(event));
          const records = await this.enrichRecordsForStorage(baseRecords, context);

          // Delegate to repository
          await this.repository.insertEventRecords(records);

          this.onStoreSuccess(context, events);
        } catch (error) {
          this.logError(
            `${this.constructor.name}.storeEvents`,
            {
              tenantId: context.tenantId,
              eventCount: events.length,
              aggregateIds: [...new Set(events.map((e) => String(e.aggregateId)))],
            },
            error,
          );
          throw error;
        }
      },
    );
  }
}
