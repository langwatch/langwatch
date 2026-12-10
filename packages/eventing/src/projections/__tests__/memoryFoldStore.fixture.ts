import type { FoldProjectionStore, FoldStateRead } from "../foldProjection.types.ts";
import type { ProjectionStoreContext } from "../projectionStoreContext.ts";

interface FoldRowVersion<State> {
  state: State;
  appliedEventIds: string[];
  /** Present when the writer said whether a replay wrote this version. */
  isReplay?: boolean;
}

type RowAddress = Pick<ProjectionStoreContext, "tenantId" | "aggregateId">;

/**
 * A fold's rows in memory, kept as ClickHouse keeps them: each store adds a version, a read
 * answers the newest, and older versions stay until the row is deleted. It cannot delete.
 */
export class UndeletableMemoryFoldStore<State> implements FoldProjectionStore<State> {
  protected readonly rows = new Map<string, FoldRowVersion<State>[]>();

  /** Every version held of one row, oldest first. */
  versionsOf(address: RowAddress): FoldRowVersion<State>[] {
    return [...(this.rows.get(rowKeyOf(address)) ?? [])];
  }

  async store(state: State, context: ProjectionStoreContext): Promise<void> {
    const version: FoldRowVersion<State> = {
      state,
      appliedEventIds: [...(context.appliedEventIds ?? [])],
      ...(context.isReplay === undefined ? {} : { isReplay: context.isReplay }),
    };
    this.rows.set(rowKeyOf(context), [...this.versionsOf(context), version]);
  }

  async get(aggregateId: string, context: ProjectionStoreContext): Promise<FoldStateRead<State>> {
    const newest = this.versionsOf({ ...context, aggregateId }).at(-1);
    return newest ? { kind: "folded", state: newest.state } : { kind: "empty" };
  }

  async getWithApplied(
    aggregateId: string,
    context: ProjectionStoreContext,
  ): Promise<{ state: State | null; appliedEventIds: string[]; miss?: "absent" }> {
    const newest = this.versionsOf({ ...context, aggregateId }).at(-1);
    if (!newest) return { state: null, appliedEventIds: [], miss: "absent" };
    return { state: newest.state, appliedEventIds: newest.appliedEventIds };
  }
}

/** The same rows over a store that can delete one, every version of it. */
export class MemoryFoldStore<State> extends UndeletableMemoryFoldStore<State> {
  async delete(aggregateId: string, context: ProjectionStoreContext): Promise<void> {
    this.rows.delete(rowKeyOf({ ...context, aggregateId }));
  }
}

function rowKeyOf({ tenantId, aggregateId }: RowAddress): string {
  return `${tenantId}\n${aggregateId}`;
}
