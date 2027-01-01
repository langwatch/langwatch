import type { OwnEventStore } from "@langwatch/eventing";

import { GATEWAY_SPEND_PIPELINE_NAME } from "../eventing/gateway-spend-commands.process.ts";
import type { GatewaySpendEventsRepository } from "../repositories/gateway-spend-events.repository.ts";
import type { GatewaySpendFoldEvictionRepository } from "../repositories/gateway-spend-fold-cache.repository.ts";

/** Where a spend event names its trace; it is empty on an admission whose trace was not known. */
const SPEND_EVENT_TRACE_ID_PATH = ["trace_id"] as const;

type SpendRows = Pick<
  GatewaySpendEventsRepository,
  "findRequestIdsOfTraces" | "findRequestIdsHoldingCallerData" | "clearCallerData"
>;

/**
 * Clears what the caller sent about its end user from spend rows (ADR-217): the rows keep their
 * amounts, and their requests' events go. It never rebuilds a row, because its events may have
 * expired before it, and a refold of none left would lose the money.
 */
export class GatewaySpendErasureService {
  #events: OwnEventStore | undefined;

  private constructor(
    private readonly rows: SpendRows,
    private readonly foldCache: GatewaySpendFoldEvictionRepository,
  ) {}

  static create({
    rows,
    foldCache,
  }: {
    rows: SpendRows;
    foldCache: GatewaySpendFoldEvictionRepository;
  }): GatewaySpendErasureService {
    return new GatewaySpendErasureService(rows, foldCache);
  }

  /** The spend pipeline's own event store, handed over when gateway_spend_processing installs. */
  bindSpendEvents(eventStore: OwnEventStore | undefined): void {
    this.#events = eventStore;
  }

  /** The log also names requests whose row has expired or is not folded yet. */
  async eraseTraces({
    tenantId,
    traceIds,
    tracesFromMs,
  }: {
    tenantId: string;
    traceIds: readonly string[];
    tracesFromMs?: number | undefined;
  }): Promise<void> {
    const ofRows = await this.rows.findRequestIdsOfTraces({ tenantId, traceIds });
    const ofEvents = await this.#erasable().findAggregateIdsOfTraces({
      tenantId,
      traceIdPath: SPEND_EVENT_TRACE_ID_PATH,
      traceIds,
      receivedAtFromMs: tracesFromMs,
    });
    await this.#erase({ tenantId, gatewayRequestIds: [...new Set([...ofRows, ...ofEvents])] });
  }

  /**
   * The same for named requests, skipping those whose row holds nothing to clear. Every one's fold
   * state is evicted: the row of an update that outlasted its last call can be clear already.
   */
  async eraseRequests({
    tenantId,
    gatewayRequestIds,
  }: {
    tenantId: string;
    gatewayRequestIds: readonly string[];
  }): Promise<number> {
    const holding = await this.rows.findRequestIdsHoldingCallerData({
      tenantId,
      gatewayRequestIds,
    });
    await this.#erase({ tenantId, gatewayRequestIds: holding });
    if (gatewayRequestIds.length > 0) await this.foldCache.evict({ tenantId, gatewayRequestIds });
    return holding.length;
  }

  /** Events first, rows next, then the cached fold state: a retry finds the rows again. */
  async #erase(input: { tenantId: string; gatewayRequestIds: readonly string[] }): Promise<void> {
    if (input.gatewayRequestIds.length === 0) return;
    await this.#erasable().erase({
      tenantId: input.tenantId,
      aggregateIds: input.gatewayRequestIds,
    });
    await this.rows.clearCallerData(input);
    await this.foldCache.evict(input);
  }

  #erasable(): Required<Pick<OwnEventStore, "findAggregateIdsOfTraces" | "erase">> {
    const events = this.#events;
    if (!events?.findAggregateIdsOfTraces || !events.erase) {
      throw new Error(
        `${GATEWAY_SPEND_PIPELINE_NAME} was installed without an event store that erases`,
      );
    }
    return { findAggregateIdsOfTraces: events.findAggregateIdsOfTraces, erase: events.erase };
  }
}
