/**
 * @vitest-environment node
 * Each subscriber kind carries the outcome it declares for a spent job onto the jobs it queues.
 * Spec: packages/eventing/specs/subscriber-dead-letter.feature
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import { EventSourcing } from "../../eventSourcing.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
} from "../../projections/foldProjection.types.ts";
import type { PeerEvent } from "../../projections/peerProjection.ts";
import { EventSourcedQueueProcessorMemory } from "../../queues/memory.ts";
import type { EventSourcedQueueDefinition } from "../../queues/queue.types.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";

const ORDER_PLACED = "lw.test.order_placed";
const orderPlacedData = z.object({ orderNo: z.number() });
const orderPlacedSchema = testEventSchema(ORDER_PLACED, orderPlacedData);
const peerOrderPlaced = [{ type: ORDER_PLACED, data: orderPlacedData }] as const;
type OrderPlaced = z.infer<typeof orderPlacedSchema>;
type Job = Record<string, unknown>;

const tenantId = createTenantId("project-1");

interface Count {
  count: number;
  lastEventOccurredAt: number;
}

function memoryStore(): FoldProjectionStore<Count> {
  const rows = new Map<string, Count>();
  return {
    store: async (state, context) => void rows.set(context.aggregateId, state),
    get: async (aggregateId) => {
      const state = rows.get(aggregateId);
      return state ? { kind: "folded", state } : { kind: "empty" };
    },
  };
}

function orderCount(): FoldProjectionDefinition<Count, OrderPlaced> & { name: "orderCount" } {
  return {
    name: "orderCount",
    version: "2026-12-15",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [ORDER_PLACED],
    init: () => ({ count: 0, lastEventOccurredAt: 0 }),
    apply: (state, event) => ({ count: state.count + 1, lastEventOccurredAt: event.occurredAt }),
    store: memoryStore(),
  };
}

/** Every subscriber kind declaring dead-letter, and one event subscriber declaring nothing. */
function register({ eventSourcing, handled }: { eventSourcing: EventSourcing; handled: string[] }) {
  const record = (name: string) => async () => void handled.push(name);
  const orders = eventSourcing.register(
    definePipeline({ name: "orders", aggregate: defineAggregate({ type: "order" }) })
      .withEvents([orderPlacedSchema])
      .withClickHouseFoldProjection(orderCount())
      .withProjectionSubscriber("notifyFold", {
        fold: "orderCount",
        onExhausted: "dead-letter",
        handler: record("notifyFold"),
      })
      .withEventSubscriber("notifyEvent", {
        events: [ORDER_PLACED],
        onExhausted: "dead-letter",
        handler: record("notifyEvent"),
      })
      .withEventSubscriber("auditEvent", { events: [ORDER_PLACED], handler: record("auditEvent") })
      .build(),
  );
  eventSourcing.register(
    definePipeline({ name: "watchers", aggregate: defineAggregate({ type: "global" }) })
      .withEvents([])
      .withPeerSubscriber("notifyPeer", {
        eventType: ORDER_PLACED,
        data: orderPlacedData,
        options: { onExhausted: "dead-letter" },
        handle: record("watchers.notifyPeer"),
      })
      .withPeerFoldProjection(
        {
          events: peerOrderPlaced,
          fold: {
            name: "orderTotals",
            version: "2026-12-15",
            eventTypes: [ORDER_PLACED],
            init: () => ({ count: 0, lastEventOccurredAt: 0 }),
            apply: (state: Count, event: PeerEvent<typeof peerOrderPlaced>) => ({
              count: state.count + 1,
              lastEventOccurredAt: event.occurredAt,
            }),
            store: memoryStore(),
            LastEventOccurredAtKey: "lastEventOccurredAt",
          },
        },
        [
          {
            name: "onTotals",
            onExhausted: "dead-letter",
            handler: record("watchers.orderTotals.onTotals"),
          },
        ],
      )
      .build(),
  );
  return { orders };
}

/** A runtime whose shared queue keeps every job it runs, to ask the queue's outcome for each. */
function runtime() {
  const ran: Job[] = [];
  let queue: EventSourcedQueueDefinition<Job> | undefined;
  const eventSourcing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    queueFactory: (definition) => {
      queue = definition;
      return new EventSourcedQueueProcessorMemory({
        ...definition,
        process: async (payload, delivery) => {
          ran.push(payload);
          await definition.process(payload, delivery);
        },
        processBatch: definition.processBatch
          ? async (payloads, delivery) => {
              ran.push(...payloads);
              await definition.processBatch!(payloads, delivery);
            }
          : undefined,
      });
    },
  });
  const outcomeOf = (jobName: string) => {
    const job = ran.find((payload) => payload.__jobName === jobName);
    expect(job, `no job ran for ${jobName}`).toBeDefined();
    return queue?.onExhausted?.(job!);
  };
  return { eventSourcing, outcomeOf };
}

describe("a subscriber's outcome for a spent job", () => {
  describe("given every subscriber kind declaring dead-letter and one declaring nothing", () => {
    describe("when each queues a job for one event", () => {
      /** @scenario "Each subscriber kind carries its declared outcome onto the jobs it queues" */
      it("routes the declared jobs to dead-letter and the undeclared one to block", async () => {
        const handled: string[] = [];
        const { eventSourcing, outcomeOf } = runtime();
        const { orders } = register({ eventSourcing, handled });
        eventSourcing.startConsumers();

        const at = Date.UTC(2026, 11, 15);
        await orders.service.storeEvents(
          [
            {
              id: "order-event-1",
              aggregateId: "order-1",
              aggregateType: "order",
              tenantId,
              type: ORDER_PLACED,
              version: "2026-12-15",
              createdAt: at,
              occurredAt: at,
              data: { orderNo: 1 },
            },
          ],
          { tenantId },
        );
        await vi.waitFor(() => expect(handled).toHaveLength(5));

        expect({
          notifyFold: outcomeOf("notifyFold"),
          notifyEvent: outcomeOf("notifyEvent"),
          notifyPeer: outcomeOf("watchers.notifyPeer"),
          onTotals: outcomeOf("watchers.orderTotals.onTotals"),
          auditEvent: outcomeOf("auditEvent"),
        }).toEqual({
          notifyFold: "dead-letter",
          notifyEvent: "dead-letter",
          notifyPeer: "dead-letter",
          onTotals: "dead-letter",
          auditEvent: "block",
        });
        await eventSourcing.close();
      });
    });
  });
});
