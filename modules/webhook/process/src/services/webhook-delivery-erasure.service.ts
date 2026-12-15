import type { JsonValue, OwnEventStore, PersistedRewrite, ProcessStore } from "@langwatch/eventing";
import { WEBHOOK_DELIVERY_PIPELINE_NAME } from "@langwatch/webhook-contract";

import type { WebhookRetentionRepository } from "../repositories/webhook-retention.repository.ts";
import {
  clearEndpointCallerData,
  clearRequestCallerData,
  ENDPOINT_ENVELOPE_PATHS,
  idsNamedInAnswers,
  REQUEST_TRACE_ID_PATHS,
  SPEND_DELIVERY_TRACE_ID_PATH,
} from "../rules/webhook-caller-data.rules.ts";
import { WEBHOOK_DELIVERY_PROCESS_NAME } from "../rules/webhook-delivery-contract.rules.ts";

/**
 * Clears what webhook deliveries keep about the end user of traces deleted forever (ADR-217): the
 * requests' state and intents, the endpoints' buffers and batches, and the receivers' stored
 * answers. A delivery not sent yet still goes out, without the person in it.
 */
export class WebhookDeliveryErasureService {
  #events: OwnEventStore | undefined;
  #processStore: ProcessStore | undefined;

  private constructor(
    private readonly log: Pick<WebhookRetentionRepository, "clearAnswersNaming">,
    private readonly now: () => number,
  ) {}

  static create({
    log,
    now = Date.now,
  }: {
    log: Pick<WebhookRetentionRepository, "clearAnswersNaming">;
    now?: () => number;
  }): WebhookDeliveryErasureService {
    return new WebhookDeliveryErasureService(log, now);
  }

  /** The delivery pipeline's own stores, handed over when webhook_delivery installs. */
  bindDeliveryStores({
    eventStore,
    processStore,
  }: {
    eventStore: OwnEventStore | undefined;
    processStore: ProcessStore;
  }): void {
    this.#events = eventStore;
    this.#processStore = processStore;
  }

  /**
   * The requests' events go last, because they name the requests a retry looks for. Everything
   * else is cleared in place, so a second run finds nothing to change.
   */
  async eraseTraces({
    organizationId,
    projectId,
    traceIds,
    tracesFromMs,
  }: {
    organizationId: string;
    projectId: string;
    traceIds: readonly string[];
    tracesFromMs?: number | undefined;
  }): Promise<void> {
    const events = this.#erasable();
    const gatewayRequestIds = await events.findAggregateIdsOfTraces({
      tenantId: projectId,
      traceIdPath: SPEND_DELIVERY_TRACE_ID_PATH,
      traceIds,
      receivedAtFromMs: tracesFromMs,
    });
    const writtenSince = tracesFromMs ?? 0;

    const requestsBeingSent = await this.#clearRequests({
      projectId,
      traceIds,
      gatewayRequestIds,
      writtenSince,
    });
    const batchesBeingSent = await this.#clearEndpoints({
      organizationId,
      projectId,
      traceIds,
      gatewayRequestIds,
      writtenSince,
    });
    await this.log.clearAnswersNaming({
      organizationId,
      projectId,
      ids: idsNamedInAnswers({ traceIds, gatewayRequestIds }),
      firedAtFromMs: writtenSince,
    });

    // A send under way read its payload before it was cleared, and may still queue or log it.
    if (requestsBeingSent || batchesBeingSent) {
      throw new Error("Webhook deliveries of the traces are still being sent");
    }
    if (gatewayRequestIds.length > 0) {
      await events.erase({ tenantId: projectId, aggregateIds: gatewayRequestIds });
    }
  }

  /**
   * One request whose rows were written after its trace's erasure had run, cleared from inside its
   * own `deliver` intent. A request that names no one costs no delete. The outbox goes last, so a
   * retry after a failure still finds the person named there.
   */
  async eraseRequest({
    projectId,
    gatewayRequestId,
  }: {
    projectId: string;
    gatewayRequestId: string;
  }): Promise<void> {
    const store = this.#installedStore();
    const ref = {
      processName: WEBHOOK_DELIVERY_PROCESS_NAME,
      projectId,
      processKey: gatewayRequestId,
    };
    const instance = await store.findByRef<JsonValue>({ ref });
    const messages = await store.findMessagesByRef({ ref });
    const kept = [instance?.state ?? null, ...messages.map(({ payload }) => payload)];
    if (kept.every((persisted) => clearRequestCallerData(persisted) === persisted)) return;

    await this.#erasable().erase({ tenantId: projectId, aggregateIds: [gatewayRequestId] });
    await this.#rewrite({
      processName: WEBHOOK_DELIVERY_PROCESS_NAME,
      projectId,
      rows: { processKeys: [gatewayRequestId] },
      rewrite: clearRequestCallerData,
    });
  }

  /**
   * Each request's own rows live under its project. They are found by request, and by trace too,
   * because a kept state can outlive the events that name its request.
   */
  async #clearRequests({
    projectId,
    traceIds,
    gatewayRequestIds,
    writtenSince,
  }: {
    projectId: string;
    traceIds: readonly string[];
    gatewayRequestIds: readonly string[];
    writtenSince: number;
  }): Promise<boolean> {
    const ofProject = {
      processName: WEBHOOK_DELIVERY_PROCESS_NAME,
      projectId,
      rewrite: clearRequestCallerData,
    };
    const byRequest = await this.#rewrite({
      ...ofProject,
      rows: { processKeys: gatewayRequestIds },
    });
    const byTrace = await this.#rewrite({
      ...ofProject,
      rows: { paths: REQUEST_TRACE_ID_PATHS, values: traceIds, writtenSince },
    });
    return byRequest || byTrace;
  }

  /** The endpoints' rows live under the organisation and mix every project's requests. */
  async #clearEndpoints({
    organizationId,
    projectId,
    traceIds,
    gatewayRequestIds,
    writtenSince,
  }: {
    organizationId: string;
    projectId: string;
    traceIds: readonly string[];
    gatewayRequestIds: readonly string[];
    writtenSince: number;
  }): Promise<boolean> {
    const erased = {
      projectId,
      traceIds: new Set(traceIds),
      gatewayRequestIds: new Set(gatewayRequestIds),
    };
    return this.#rewrite({
      processName: WEBHOOK_DELIVERY_PROCESS_NAME,
      projectId: organizationId,
      rows: {
        paths: ENDPOINT_ENVELOPE_PATHS,
        values: [...traceIds, ...gatewayRequestIds],
        writtenSince,
      },
      rewrite: (persisted) => clearEndpointCallerData({ persisted, erased }),
    });
  }

  /**
   * Answers whether a selected delivery is being sent. States go first: a state cleared after its
   * intents could queue one more uncleared intent.
   */
  async #rewrite(rewrite: PersistedRewrite): Promise<boolean> {
    const store = this.#installedStore();
    await store.rewriteInstanceStates(rewrite);
    const { leased } = await store.rewriteOutboxPayloads({ ...rewrite, now: this.now() });
    return leased > 0;
  }

  #installedStore(): ProcessStore {
    if (!this.#processStore) {
      throw new Error(`${WEBHOOK_DELIVERY_PIPELINE_NAME} is not installed here`);
    }
    return this.#processStore;
  }

  #erasable(): Required<Pick<OwnEventStore, "findAggregateIdsOfTraces" | "erase">> {
    const events = this.#events;
    if (!events?.findAggregateIdsOfTraces || !events.erase) {
      throw new Error(
        `${WEBHOOK_DELIVERY_PIPELINE_NAME} was installed without an event store that erases`,
      );
    }
    return { findAggregateIdsOfTraces: events.findAggregateIdsOfTraces, erase: events.erase };
  }
}
