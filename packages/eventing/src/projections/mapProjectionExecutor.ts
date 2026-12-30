import { createLogger } from "@langwatch/observability";

import type { Event } from "../domain/types.ts";
import type { EventKeyHolder } from "../stores/repositories/eventRepository.types.ts";
import { compareOrdinal } from "../utils/compareOrdinal.ts";
import type { BulkAppendContext, MapProjectionDefinition } from "./mapProjection.types.ts";
import type { ProjectionStoreContext } from "./projectionStoreContext.ts";

const logger = createLogger("langwatch:event-sourcing:map-executor");

/**
 * Executes a map projection for a single event. Stateless; each event is
 * processed independently.
 */
export class MapProjectionExecutor {
  /**
   * Transforms an event into a record; returns null if skipped as duplicate
   * or if map() returned null.
   */
  async execute<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    event: E,
    context: ProjectionStoreContext,
  ): Promise<Record | null> {
    const duplicates = await this.duplicateDeliveries(projection, [event], [context]);
    if (duplicates.has(event)) return null;

    const record = projection.map(event);

    if (record === null) {
      return null;
    }

    await projection.store.append(record, context);

    return record;
  }

  /**
   * Maps a same-tenant queue batch and persists it with one store operation
   * when the projection exposes `bulkAppend`.
   */
  async executeBatch<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    events: readonly E[],
    contexts: readonly ProjectionStoreContext[],
  ): Promise<{ event: E; record: Record }[]> {
    if (events.length !== contexts.length) {
      throw new Error("Map projection batch events and contexts must align");
    }

    const mapped = await this.mapBatchItems(projection, events, contexts);
    if (mapped.length === 0) return [];

    await this.persistMappedBatch(projection, mapped);

    return mapped.map(({ event, record }) => ({ event, record }));
  }

  /** Maps each event in a batch, skipping duplicate deliveries and null records. */
  private async mapBatchItems<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    events: readonly E[],
    contexts: readonly ProjectionStoreContext[],
  ): Promise<{ event: E; record: Record; context: ProjectionStoreContext }[]> {
    const mapped: {
      event: E;
      record: Record;
      context: ProjectionStoreContext;
    }[] = [];
    const duplicates = await this.duplicateDeliveries(projection, events, contexts);
    for (let index = 0; index < events.length; index++) {
      const event = events[index]!;
      const context = contexts[index]!;
      if (duplicates.has(event)) continue;
      const record = projection.map(event);
      if (record !== null) mapped.push({ event, record, context });
    }
    return mapped;
  }

  /** Persists a mapped batch, via `bulkAppend` when the store exposes one. */
  private async persistMappedBatch<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    mapped: { event: E; record: Record; context: ProjectionStoreContext }[],
  ): Promise<void> {
    if (projection.store.bulkAppend) {
      const first = mapped[0]!.context;
      const bulkContext: BulkAppendContext = {
        tenantId: first.tenantId,
        retentionPolicy: first.retentionPolicy,
      };
      for (const item of mapped) {
        if (item.context.tenantId !== bulkContext.tenantId) {
          throw new Error("Map projection batches cannot cross tenants");
        }
      }
      await projection.store.bulkAppend(
        mapped.map(({ record }) => record),
        bulkContext,
      );
    } else {
      for (const { record, context } of mapped) {
        await projection.store.append(record, context);
      }
    }
  }

  /**
   * The duplicate deliveries among these: an earlier event holds the same
   * idempotency key. Fails open on key-holder lag (worst case: transient
   * over-count, never undercount).
   */
  private async duplicateDeliveries<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    events: readonly E[],
    contexts: readonly ProjectionStoreContext[],
  ): Promise<ReadonlySet<E>> {
    const duplicates = new Set<E>();
    if (!projection.options?.dedupeByIdempotencyKey) return duplicates;

    const keyed = events.flatMap((event, index) =>
      event.idempotencyKey ? [{ event, key: event.idempotencyKey, context: contexts[index]! }] : [],
    );
    const firstEventIdOf = await this.firstHolderLookup(projection, keyed);
    for (const { event, key, context } of keyed) {
      const firstEventId = await firstEventIdOf(event, context);
      if (firstEventId === undefined || firstEventId === event.id) continue;
      duplicates.add(event);
      logger.info(
        {
          projection: projection.name,
          aggregateId: context.aggregateId,
          tenantId: context.tenantId,
          eventId: event.id,
          firstEventId,
          idempotencyKey: key,
        },
        "Skipping duplicate delivery — idempotency key already held by an earlier event",
      );
    }
    return duplicates;
  }

  /**
   * How to ask who first held an event's key, up to that event: one read of
   * the whole batch's keys when the log answers it, else each event's history.
   */
  private async firstHolderLookup<Record, E extends Event>(
    projection: MapProjectionDefinition<Record, E>,
    keyed: readonly { event: E; context: ProjectionStoreContext }[],
  ): Promise<
    (event: E, context: ProjectionStoreContext) => Promise<string | undefined> | string | undefined
  > {
    const { keyHolderLoader, eventLoaderUpTo } = projection;
    if (keyHolderLoader) {
      const holders = new Map<string, EventKeyHolder>();
      for (const tenantId of new Set(keyed.map(({ context }) => context.tenantId))) {
        const found = await keyHolderLoader({
          tenantId,
          events: keyed.flatMap((item) => (item.context.tenantId === tenantId ? [item.event] : [])),
        });
        for (const holder of found) holders.set(holderKey({ tenantId, ...holder }), holder);
      }
      return (event, { tenantId }) => {
        const { aggregateId, idempotencyKey = "" } = event;
        const holder = holders.get(holderKey({ tenantId, aggregateId, idempotencyKey }));
        return holder && heldUpTo(holder, event) ? holder.eventId : undefined;
      };
    }
    if (eventLoaderUpTo) {
      return async (event, { tenantId, aggregateId }) => {
        const history = await eventLoaderUpTo({ tenantId, aggregateId, upToEvent: event });
        return history.find((e) => e.idempotencyKey === event.idempotencyKey)?.id;
      };
    }
    return () => undefined;
  }
}

function holderKey({
  tenantId,
  aggregateId,
  idempotencyKey,
}: {
  tenantId: string;
  aggregateId: string;
  idempotencyKey: string;
}): string {
  return JSON.stringify([tenantId, aggregateId, idempotencyKey]);
}

/** Whether the holder is this event or one the log accepted before it, never a later copy. */
function heldUpTo(holder: EventKeyHolder, event: Event): boolean {
  if (holder.eventTimestamp !== event.createdAt) return holder.eventTimestamp < event.createdAt;
  return compareOrdinal(holder.eventId, event.id) <= 0;
}
