import type {
  AppendStore,
  BulkAppendContext,
  Event,
  EventStoreGate,
  FoldProjectionStore,
  ProjectionStoreContext,
} from "@langwatch/eventing";

import type { TraceErasedWriteService } from "../features/removal/services/trace-erased-write.service.ts";

type ErasedWrites = Pick<TraceErasedWriteService, "write">;

/** A map store that writes no row of an erased trace (ADR-217 §9). */
export class ErasedTraceAppendStore<Row extends { traceId: string }> implements AppendStore<Row> {
  private constructor(
    private readonly store: AppendStore<Row> & Required<Pick<AppendStore<Row>, "bulkAppend">>,
    private readonly erasedWrites: ErasedWrites,
  ) {}

  static create<Row extends { traceId: string }>({
    store,
    erasedWrites,
  }: {
    store: AppendStore<Row> & Required<Pick<AppendStore<Row>, "bulkAppend">>;
    erasedWrites: ErasedWrites;
  }): ErasedTraceAppendStore<Row> {
    return new ErasedTraceAppendStore(store, erasedWrites);
  }

  async append(record: Row, context: ProjectionStoreContext): Promise<void> {
    await this.erasedWrites.write({
      tenantId: String(context.tenantId),
      records: [record],
      traceIdOf: ({ traceId }) => traceId,
      write: () => this.store.append(record, context),
    });
  }

  async bulkAppend(records: Row[], context: BulkAppendContext): Promise<void> {
    await this.erasedWrites.write({
      tenantId: String(context.tenantId),
      records,
      traceIdOf: ({ traceId }) => traceId,
      write: (kept) => this.store.bulkAppend(kept, context),
    });
  }
}

/**
 * A trace fold's store that writes no state of an erased trace (ADR-217 §9). It goes around the
 * fold cache and the tier a replay writes, so a refused state is not cached either, and one cached
 * by a write that the deletion overtook is dropped with its row.
 */
export function erasedTraceFoldStore<State>({
  store,
  erasedWrites,
}: {
  store: FoldProjectionStore<State>;
  erasedWrites: ErasedWrites;
}): FoldProjectionStore<State> {
  const { replayTier, storeBatch } = store;
  const evict = async (contexts: readonly ProjectionStoreContext[]): Promise<void> => {
    await store.evict?.(contexts);
  };
  return {
    get: (aggregateId, context) => store.get(aggregateId, context),
    store: async (state, context) => {
      let stored: State | void = undefined;
      await erasedWrites.write({
        tenantId: String(context.tenantId),
        records: [state],
        traceIdOf: () => String(context.aggregateId),
        write: async () => {
          stored = await store.store(state, context);
        },
        forget: () => evict([context]),
      });
      return stored;
    },
    ...(storeBatch && {
      storeBatch: async (entries) => {
        const tenantIds = new Set(entries.map(({ context }) => String(context.tenantId)));
        for (const tenantId of tenantIds) {
          await erasedWrites.write({
            tenantId,
            records: entries.filter(({ context }) => String(context.tenantId) === tenantId),
            traceIdOf: ({ context }) => String(context.aggregateId),
            write: (kept) => storeBatch.call(store, kept),
            forget: (erased) => evict(erased.map(({ context }) => context)),
          });
        }
      },
    }),
    ...(replayTier && {
      replayTier: () => erasedTraceFoldStore({ store: replayTier.call(store), erasedWrites }),
    }),
    ...(store.evict && { evict }),
    ...(store.getWithApplied && { getWithApplied: store.getWithApplied.bind(store) }),
    ...(store.delete && { delete: store.delete.bind(store) }),
  };
}

/** Stores no event of an erased trace, for the pipelines whose aggregate id is the trace id. */
export function erasedTraceEventGate<EventType extends Event>(
  erasedWrites: ErasedWrites,
): EventStoreGate<EventType> {
  return async ({ tenantId, events, store }) => {
    await erasedWrites.write({
      tenantId,
      records: events,
      traceIdOf: ({ aggregateId }) => String(aggregateId),
      write: store,
    });
  };
}
