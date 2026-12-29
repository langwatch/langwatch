import type { Event } from "../domain/types.ts";
import { ConfigurationError } from "../services/errorHandling.ts";
import { compareEventLogPageOrder } from "../stores/event-log-page-order.ts";
import type { EventEraseScope } from "../stores/eventEraseScope.ts";
import type {
  EventStore,
  StoredEventKey,
  EventStoreEventReadInput,
  EventStoreReadContext,
} from "../stores/eventStore.types.ts";
import type { EventKeyHolder } from "../stores/repositories/eventRepository.types.ts";
import { compareOrdinal } from "../utils/compareOrdinal.ts";
import type { EventUpcaster } from "./eventUpcast.ts";

/**
 * One pipeline's reads of the shared log with its upcasts applied (§9; Alex, 2026-10-06): a read
 * of its own aggregate also reads the aggregate types it renamed, answers each event once, in log
 * order, and parses a stored type with the current schema. Spec: specs/event-upcast.feature.
 */
export function upcastEventStore<EventType extends Event>({
  store,
  upcaster,
  parseEvent,
}: {
  store: EventStore<EventType>;
  upcaster: EventUpcaster;
  parseEvent: (value: unknown) => EventType;
}): EventStore<EventType> {
  return upcaster.active ? new UpcastingEventStore(store, upcaster, parseEvent) : store;
}

class UpcastingEventStore<EventType extends Event> implements EventStore<EventType> {
  constructor(
    private readonly store: EventStore<EventType>,
    private readonly upcaster: EventUpcaster,
    private readonly parseEvent: (value: unknown) => EventType,
  ) {}

  storeEvents(
    events: readonly EventType[],
    context: EventStoreReadContext<EventType>,
    aggregateType: string,
  ): Promise<void> {
    return this.store.storeEvents(events, context, aggregateType);
  }

  /** Finds them under the current type and every type they were stored under, each id once. */
  async findAggregateIdsOfTraces(request: {
    tenantId: string;
    aggregateType: string;
    traceIdPath: readonly string[];
    traceIds: readonly string[];
    receivedAtFromMs?: number | undefined;
  }): Promise<readonly string[]> {
    if (!this.store.findAggregateIdsOfTraces) {
      throw new ConfigurationError(
        "UpcastingEventStore.findAggregateIdsOfTraces",
        "This event log cannot find aggregates by trace.",
        { aggregateType: request.aggregateType },
      );
    }
    const found = new Set<string>();
    for (const aggregateType of this.#aggregateTypes(request.aggregateType)) {
      const ids = await this.store.findAggregateIdsOfTraces({ ...request, aggregateType });
      for (const id of ids) found.add(id);
    }
    return [...found];
  }

  /** Erases the aggregates under the current type and every type they were stored under. */
  async eraseAggregates(
    request: {
      tenantId: string;
      aggregateType: string;
      aggregateIds: readonly string[];
    } & EventEraseScope,
  ): Promise<void> {
    if (!this.store.eraseAggregates) {
      throw new ConfigurationError(
        "UpcastingEventStore.eraseAggregates",
        "This event log cannot erase an aggregate's events.",
        { aggregateType: request.aggregateType },
      );
    }
    for (const aggregateType of this.#aggregateTypes(request.aggregateType)) {
      await this.store.eraseAggregates({ ...request, aggregateType });
    }
  }

  async getEvent(input: EventStoreEventReadInput): Promise<EventType> {
    let firstError: unknown;
    for (const aggregateType of this.#aggregateTypes(input.aggregateType)) {
      try {
        return this.#current(await this.store.getEvent({ ...input, aggregateType }));
      } catch (error) {
        firstError ??= error;
      }
    }
    throw firstError;
  }

  getEvents(request: Parameters<EventStore<EventType>["getEvents"]>[0]) {
    return this.#merged(request.aggregateType, (aggregateType) =>
      this.store.getEvents({ ...request, aggregateType }),
    );
  }

  findEventsOfAggregates(request: Parameters<EventStore<EventType>["findEventsOfAggregates"]>[0]) {
    return this.#merged(request.aggregateType, (aggregateType) =>
      this.store.findEventsOfAggregates({ ...request, aggregateType }),
    );
  }

  async findEventKeysOfAggregates(
    request: Parameters<EventStore<EventType>["findEventKeysOfAggregates"]>[0],
  ): Promise<readonly StoredEventKey[]> {
    const reads = await Promise.all(
      this.#aggregateTypes(request.aggregateType).map((aggregateType) =>
        this.store.findEventKeysOfAggregates({ ...request, aggregateType }),
      ),
    );
    return reads.flat();
  }

  getEventsOccurredSince(request: Parameters<EventStore<EventType>["getEventsOccurredSince"]>[0]) {
    return this.#merged(request.aggregateType, (aggregateType) =>
      this.store.getEventsOccurredSince({ ...request, aggregateType }),
    );
  }

  getEventsUpTo(request: Parameters<EventStore<EventType>["getEventsUpTo"]>[0]) {
    return this.#merged(request.aggregateType, (aggregateType) =>
      this.store.getEventsUpTo({ ...request, aggregateType }),
    );
  }

  get getEventsUpToPaged(): EventStore<EventType>["getEventsUpToPaged"] {
    const paged = this.store.getEventsUpToPaged?.bind(this.store);
    if (!paged) return undefined;
    return async (request) => {
      const merged = await this.#merged(request.aggregateType, (aggregateType) =>
        paged({ ...request, aggregateType }),
      );
      // Each type's page is the first `limit` after the cursor in page order, so the merged
      // page is the first `limit` of their union in that same order, not in log order.
      return merged.toSorted(compareEventLogPageOrder).slice(0, request.limit);
    };
  }

  async countEventsBefore(
    request: Parameters<EventStore<EventType>["countEventsBefore"]>[0],
  ): Promise<number> {
    const counts = await Promise.all(
      this.#aggregateTypes(request.aggregateType).map((aggregateType) =>
        this.store.countEventsBefore({ ...request, aggregateType }),
      ),
    );
    return counts.reduce((sum, count) => sum + count, 0);
  }

  /** Across the renamed types too: an aggregate's earlier events may sit under a former type. */
  get probeEventsBefore(): EventStore<EventType>["probeEventsBefore"] {
    const probe = this.store.probeEventsBefore?.bind(this.store);
    if (!probe) return undefined;
    return async (request) => {
      const probes = await Promise.all(
        this.#aggregateTypes(request.aggregateType).map((aggregateType) =>
          probe({ ...request, aggregateType }),
        ),
      );
      return {
        hasEvent: probes.some((each) => each.hasEvent),
        hasEarlierEvents: probes.some((each) => each.hasEarlierEvents),
      };
    };
  }

  /** Across the renamed types too, the earliest of each type's holders of a key. */
  get findFirstKeyHolders(): EventStore<EventType>["findFirstKeyHolders"] {
    const find = this.store.findFirstKeyHolders?.bind(this.store);
    if (!find) return undefined;
    return async (request) => {
      const found = await Promise.all(
        this.#aggregateTypes(request.aggregateType).map((aggregateType) =>
          find({ ...request, aggregateType }),
        ),
      );
      const holders = new Map<string, EventKeyHolder>();
      for (const holder of found.flat()) {
        const key = JSON.stringify([holder.aggregateId, holder.idempotencyKey]);
        const known = holders.get(key);
        if (!known || holdsEarlier(holder, known)) holders.set(key, holder);
      }
      return [...holders.values()];
    };
  }

  /** The pipeline's own aggregate type and those it renamed; any other aggregate reads as asked. */
  #aggregateTypes(aggregateType: string): string[] {
    const own = this.upcaster.upcasts?.aggregateType;
    return aggregateType === own ? [own, ...this.upcaster.formerAggregateTypes] : [aggregateType];
  }

  async #merged(
    aggregateType: string,
    read: (aggregateType: string) => Promise<readonly EventType[]>,
  ): Promise<readonly EventType[]> {
    const types = this.#aggregateTypes(aggregateType);
    const reads = await Promise.all(types.map(read));
    const byId = new Map<string, EventType>();
    for (const stored of reads.flat()) {
      const known = byId.get(stored.id);
      // A row rewritten to the current type wins over its stored original.
      if (!known || this.upcaster.declaresFrom(known.type)) byId.set(stored.id, stored);
    }
    const events = [...byId.values()].map((stored) => this.#current(stored));
    return types.length > 1 ? events.toSorted(logOrder) : events;
  }

  #current(stored: EventType): EventType {
    return this.upcaster.declaresFrom(stored.type)
      ? this.parseEvent(this.upcaster.apply(stored))
      : stored;
  }
}

function holdsEarlier(left: EventKeyHolder, right: EventKeyHolder): boolean {
  if (left.eventTimestamp !== right.eventTimestamp)
    return left.eventTimestamp < right.eventTimestamp;
  return compareOrdinal(left.eventId, right.eventId) < 0;
}

/** The log's order, `EventTimestamp, EventId`, as ClickHouse and the memory repository read it. */
function logOrder(left: Event, right: Event): number {
  if (left.createdAt !== right.createdAt) return left.createdAt - right.createdAt;
  return compareOrdinal(left.id, right.id);
}
