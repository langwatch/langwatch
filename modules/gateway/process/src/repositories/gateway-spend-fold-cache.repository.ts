import type { FoldProjectionStore } from "@langwatch/eventing";

/** Drops cached fold state; holds no way to read or write the projection. */
export interface GatewaySpendFoldEvictionRepository {
  /** Drops these requests' cached state, so no later fold reads what an erasure cleared. */
  evict(input: { tenantId: string; gatewayRequestIds: readonly string[] }): Promise<void>;
}

/** The spend fold's read-through cache in front of its ledger (ADR-066). */
export interface GatewaySpendFoldCacheRepository extends GatewaySpendFoldEvictionRepository {
  cached<State>(store: FoldProjectionStore<State>): FoldProjectionStore<State>;
}
