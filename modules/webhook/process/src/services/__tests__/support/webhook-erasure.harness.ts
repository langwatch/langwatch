/**
 * Deliveries left at every stage one can be kept at, over any pair of stores: the event that
 * queued it, the request's own state and intent, an endpoint's buffer, and batches sent or refused.
 */
import {
  buildIntentHandlers,
  buildProcessDefinition,
  buildProcessManager,
  type EventSourcing,
  OutboxDispatcherService,
  type OwnEventStore,
  type ProcessDefinition,
  ProcessManagerService,
  type ProcessStore,
} from "@langwatch/eventing";
import {
  WEBHOOK_SPEND_DELIVERY_REQUESTED_EVENT_TYPE,
  type WebhookSpendDeliveryRequest,
} from "@langwatch/webhook-contract";

import { ErasedTraces } from "../../../__tests__/fixtures/erased-traces.fixture.ts";
import { spendSteps } from "../../../__tests__/fixtures/spend-delivery.fixtures.ts";
import { buildWebhookDeliveryPipeline } from "../../../eventing/webhook-delivery.pipeline.ts";
import {
  type WebhookSpendDeliveryRequestedEvent,
  webhookSpendDeliveryRequestedEventSchema,
} from "../../../eventing/webhook-spend-delivery.intent.ts";
import type { WebhookRepositories } from "../../../repositories/webhook.repositories.ts";
import {
  sendBatchSchema,
  WEBHOOK_DELIVERY_PROCESS_NAME,
  type WebhookDeliveryState,
} from "../../../rules/webhook-delivery-contract.rules.ts";
import { WebhookDeliveryErasureService } from "../../webhook-delivery-erasure.service.ts";
import {
  type WebhookDeliveryProcessDeps,
  WebhookDeliveryService,
} from "../../webhook-delivery.service.ts";

export const PERSON = "person-5f1c0a";

export interface SentRequest {
  projectId: string;
  requestId: string;
  traceId: string;
}

interface DeliveredEnvelope {
  id: string;
  data: Record<string, unknown>;
}

type Endpoints = { refusing: string; buffering: string; accepting: string };

export class WebhookDeliveryErasureHarness {
  readonly erasure: WebhookDeliveryErasureService;
  /** What each endpoint's receiver was sent, in order. */
  readonly received: { endpointId: string; envelopes: DeliveredEnvelope[] }[] = [];
  refuses = true;
  /** What trace answers webhook: nothing is deleted until a test says so. */
  readonly traces = new ErasedTraces();
  #clock = Date.now();
  readonly #requestSpendDelivery: (request: WebhookSpendDeliveryRequest) => Promise<unknown>;
  readonly #process: ProcessManagerService<WebhookDeliveryState>;
  readonly #outbox: OutboxDispatcherService;

  private constructor(
    private readonly parts: {
      organizationId: string;
      processStore: ProcessStore;
      endpoints: Endpoints;
      requests: readonly SentRequest[];
    },
    private readonly setup: {
      runtime: EventSourcing;
      eventStore: OwnEventStore;
      repositories: Pick<WebhookRepositories, "endpoints" | "retention">;
    },
  ) {
    const { runtime, eventStore, repositories } = setup;
    const { processStore } = parts;
    const { commands } = runtime.register(
      buildWebhookDeliveryPipeline({ erasedCallers: this.traces.erasedCallers }),
    );
    this.#requestSpendDelivery = async (request) =>
      commands.requestSpendDelivery?.send({ ...request, tenantId: request.spend.data.tenantId });

    this.erasure = WebhookDeliveryErasureService.create({
      log: repositories.retention,
      now: () => this.#clock,
    });
    this.erasure.bindDeliveryStores({ eventStore, processStore });

    const deps: WebhookDeliveryProcessDeps = {
      processStore,
      endpoints: repositories.endpoints,
      pruneExpiredIdempotencyReceipts: async () => 0,
      dispatch: async (input) => this.#receive(input),
      getPlan: async () => ({ webhookEndpointsEnabled: true }),
      erasedCallers: this.traces.erasedCallers,
      erasure: this.erasure,
      now: () => this.#clock,
    };
    const { config } = buildProcessManager({
      name: WEBHOOK_DELIVERY_PROCESS_NAME,
      applier: WebhookDeliveryService.create(deps).processManager(),
    });
    this.#process = new ProcessManagerService({
      definition: buildProcessDefinition(config) as ProcessDefinition<WebhookDeliveryState>,
      store: processStore,
    });
    this.#outbox = new OutboxDispatcherService({
      store: processStore,
      handlers: buildIntentHandlers(config),
      processNames: [WEBHOOK_DELIVERY_PROCESS_NAME],
      retryDelayMs: () => 60_000,
    });
  }

  /** Every request admitted, confirmed and fanned out to the three endpoints. */
  static async create({
    organizationId,
    requests,
    processStore,
    ...setup
  }: {
    organizationId: string;
    requests: readonly SentRequest[];
    processStore: ProcessStore;
    runtime: EventSourcing;
    eventStore: OwnEventStore;
    repositories: Pick<WebhookRepositories, "endpoints" | "retention">;
  }): Promise<WebhookDeliveryErasureHarness> {
    const endpoint = async (maxBatchDelayMs: number): Promise<string> => {
      const created = await setup.repositories.endpoints.create({
        organizationId,
        url: "https://receiver.example.com/hooks",
        enabledEvents: ["gateway.request.completed"],
        maxBatchDelayMs,
      });
      return created.endpoint.id;
    };
    const endpoints = {
      refusing: await endpoint(0),
      buffering: await endpoint(60_000),
      accepting: await endpoint(0),
    };
    const harness = new WebhookDeliveryErasureHarness(
      { organizationId, processStore, endpoints, requests },
      setup,
    );
    for (const request of requests) await harness.handOver(request);
    await harness.dispatch();
    return harness;
  }

  /** Runs what is due, one second on, as the worker's dispatcher would. */
  async dispatch({ laterMs = 1_000 }: { laterMs?: number } = {}): Promise<void> {
    this.#clock += laterMs;
    for (let pass = 0; pass < 4; pass++) {
      await this.#outbox.runOnce({ now: this.#clock, limit: 50 });
    }
  }

  /** Wakes the buffering endpoint's stream once its batch delay is over. */
  async flushBuffer(): Promise<void> {
    const ref = this.#endpointRef(this.parts.endpoints.buffering);
    const stream = await this.parts.processStore.findByRef({ ref });
    if (!stream?.nextWakeAt) throw new Error("the buffering endpoint has no due wake");
    this.#clock = Math.max(this.#clock, stream.nextWakeAt);
    await this.#process.handleWake({
      wake: { ref, revision: stream.revision, wakeAt: stream.nextWakeAt },
      now: this.#clock,
    });
    await this.dispatch();
  }

  /** Leases one pending batch, as a dispatcher that is sending it right now holds it. */
  async holdOneBatch({ leaseDurationMs }: { leaseDurationMs: number }): Promise<void> {
    this.#clock += 61_000;
    await this.parts.processStore.leaseDueMessages({
      now: this.#clock,
      limit: 100,
      leaseDurationMs,
      processNames: [WEBHOOK_DELIVERY_PROCESS_NAME],
    });
  }

  passTime(ms: number): void {
    this.#clock += ms;
  }

  /** Every kept copy that names the person, as `<where> <project>/<request>`. */
  async processCopiesNamingPerson(
    requests: readonly SentRequest[] = this.parts.requests,
  ): Promise<string[]> {
    const { processStore, endpoints } = this.parts;
    const found = new Set<string>();
    const note = (where: string, owner: string, kept: unknown): void => {
      if (JSON.stringify(kept ?? null).includes(PERSON)) found.add(`${where} ${owner}`);
    };
    for (const { projectId, requestId } of requests) {
      const ref = {
        processName: WEBHOOK_DELIVERY_PROCESS_NAME,
        projectId,
        processKey: requestId,
      };
      const owner = `${projectId}/${requestId}`;
      note("state", owner, (await processStore.findByRef({ ref }))?.state);
      for (const message of await processStore.findMessagesByRef({ ref })) {
        note(message.intentType, owner, message.payload);
      }
    }
    for (const [name, endpointId] of Object.entries(endpoints)) {
      const ref = this.#endpointRef(endpointId);
      const stream = await processStore.findByRef<{ pending: { envelope: DeliveredEnvelope }[] }>({
        ref,
      });
      for (const { envelope } of stream?.state.pending ?? []) {
        note(`${name} buffer`, ownerOf(envelope), envelope);
      }
      for (const message of await processStore.findMessagesByRef({ ref })) {
        if (message.intentType !== "sendBatch") continue;
        for (const envelope of sendBatchSchema.parse(message.payload).envelopes) {
          note(`${name} batch`, ownerOf(envelope), envelope);
        }
      }
    }
    return [...found].toSorted();
  }

  /** The bodies one endpoint's receiver got for a request, oldest first. */
  receivedBy(endpoint: keyof Endpoints, requestId: string): Record<string, unknown>[] {
    return this.received
      .filter((sent) => sent.endpointId === this.parts.endpoints[endpoint])
      .flatMap((sent) => sent.envelopes)
      .map((envelope) => envelope.data)
      .filter((data) => data.gateway_request_id === requestId);
  }

  /** Gateway's two facts of a request, queued as events and folded by the delivery process. */
  async handOver(request: SentRequest): Promise<void> {
    const queued = await this.queue(request);
    await queued.handle();
  }

  /** The same two facts stored as events, which the delivery process folds only on `handle`. */
  async queue({
    projectId,
    requestId,
    traceId,
  }: SentRequest): Promise<{ handle: () => Promise<void> }> {
    const { admitted, confirmed } = spendSteps({
      organizationId: this.parts.organizationId,
      projectId,
      requestId,
      admittedAt: this.#clock,
      traceId,
      caller: { endUserId: PERSON, labels: [PERSON], metadata: JSON.stringify({ user: PERSON }) },
    });
    for (const step of [admitted, confirmed]) await this.#requestSpendDelivery(step);
    const stored = await this.setup.eventStore.read({
      tenantId: projectId,
      aggregateId: requestId,
      accepts: isSpendDeliveryRequest,
    });
    const handle = async (): Promise<void> => {
      for (const { data } of stored) {
        await this.#process.handleEvent({
          envelope: {
            eventId: data.sourceEventId,
            eventType: WEBHOOK_SPEND_DELIVERY_REQUESTED_EVENT_TYPE,
            occurredAt: this.#clock,
            tenantId: projectId,
            projectId,
            processKey: requestId,
            payload: JSON.parse(JSON.stringify(data)),
          },
          now: this.#clock,
        });
      }
    };
    return { handle };
  }

  async #receive(
    input: Parameters<WebhookDeliveryProcessDeps["dispatch"]>[0],
  ): ReturnType<WebhookDeliveryProcessDeps["dispatch"]> {
    const { batch } = JSON.parse(input.body) as { batch: DeliveredEnvelope[] };
    this.received.push({ endpointId: input.endpointId, envelopes: batch });
    if (this.refuses && input.endpointId === this.parts.endpoints.refusing) {
      return { verdict: "retryable", status: 500, error: "HTTP 500", body: input.body };
    }
    return { verdict: "success", status: 200 };
  }

  #endpointRef(endpointId: string) {
    return {
      processName: WEBHOOK_DELIVERY_PROCESS_NAME,
      projectId: this.parts.organizationId,
      processKey: `endpoint:${endpointId}`,
    };
  }
}

function isSpendDeliveryRequest(event: unknown): event is WebhookSpendDeliveryRequestedEvent {
  return webhookSpendDeliveryRequestedEventSchema.validate(event);
}

function ownerOf({ data }: DeliveredEnvelope): string {
  return `${String(data.project_id)}/${String(data.gateway_request_id)}`;
}
