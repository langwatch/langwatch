/**
 * @vitest-environment node
 * A subscriber whose order is not load-bearing dead-letters a spent job, on a real Group Queue.
 * Needs Redis at LANGWATCH_TEST_REDIS_URL, else REDIS_URL, else localhost:6379.
 * Spec: packages/eventing/specs/subscriber-dead-letter.feature
 */
import { randomUUID } from "node:crypto";

import { NonRetryableGroupQueueError } from "@langwatch/group-queue";
import {
  CachedLuaScript,
  decodeJobEnvelope,
  dlqGroupKeys,
  dlqIndexKey,
  REPLAY_FROM_DLQ_LUA,
} from "@langwatch/group-queue/operational";
import { nowEpochMs } from "@langwatch/time";
import IORedis, { type Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import { EventSourcing } from "../../eventSourcing.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
  FoldStateRead,
} from "../../projections/foldProjection.types.ts";
import { createEventingGroupQueueFactory } from "../../queues/groupQueueFactory.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";

const ORDER_PLACED = "lw.test.order_placed";
const orderPlacedData = z.object({ orderNo: z.number() });
const orderPlacedSchema = testEventSchema(ORDER_PLACED, orderPlacedData);
type OrderPlaced = z.infer<typeof orderPlacedSchema>;

const tenantId = createTenantId("project-1");
const KEY_NAMESPACE = "test/subdlq";
const POISON_ORDER = 1;
/** The order a dead-lettered job was queued for: a fold subscriber's job wraps its event. */
const deadLetteredOrderNo = z.union([
  z
    .object({ event: z.object({ data: orderPlacedData }) })
    .transform((job) => job.event.data.orderNo),
  z.object({ data: orderPlacedData }).transform((job) => job.data.orderNo),
]);

/** Each subscriber's handler: refuses the poison order until `fixed`, records the rest. */
class Reactions {
  fixed = false;
  readonly handled: string[] = [];

  async handle(subscriber: string, orderNo: number): Promise<void> {
    if (orderNo === POISON_ORDER && !this.fixed) {
      throw new NonRetryableGroupQueueError(`${subscriber} refuses order ${orderNo}`);
    }
    this.handled.push(`${subscriber}:${orderNo}`);
  }
}

class OrderCountRows implements FoldProjectionStore<{ count: number }> {
  readonly rows = new Map<string, { count: number }>();

  async store(state: { count: number }, context: { aggregateId: string }): Promise<void> {
    this.rows.set(context.aggregateId, state);
  }

  async get(aggregateId: string): Promise<FoldStateRead<{ count: number }>> {
    const state = this.rows.get(aggregateId);
    return state ? { kind: "folded", state } : { kind: "empty" };
  }
}

function orderCount(): FoldProjectionDefinition<{ count: number }, OrderPlaced> & {
  name: "orderCount";
} {
  return {
    name: "orderCount",
    version: "2026-12-15",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [ORDER_PLACED],
    init: () => ({ count: 0 }),
    apply: (state) => ({ count: state.count + 1 }),
    store: new OrderCountRows(),
  };
}

function ordersPipeline(reactions: Reactions) {
  return definePipeline({ name: "orders", aggregate: defineAggregate({ type: "order" }) })
    .withEvents([orderPlacedSchema])
    .withClickHouseFoldProjection(orderCount())
    .withProjectionSubscriber("notifyFold", {
      fold: "orderCount",
      onExhausted: "dead-letter",
      handler: (event) => reactions.handle("notifyFold", event.data.orderNo),
    })
    .withEventSubscriber("notifyEvent", {
      events: [ORDER_PLACED],
      onExhausted: "dead-letter",
      handler: (event) => reactions.handle("notifyEvent", event.data.orderNo),
    })
    .withEventSubscriber("auditEvent", {
      events: [ORDER_PLACED],
      handler: (event) => reactions.handle("auditEvent", event.data.orderNo),
    })
    .build();
}

function watchersPipeline(reactions: Reactions) {
  return definePipeline({ name: "watchers", aggregate: defineAggregate({ type: "global" }) })
    .withEvents([])
    .withPeerSubscriber("notifyPeer", {
      eventType: ORDER_PLACED,
      data: orderPlacedData,
      options: { onExhausted: "dead-letter" },
      handle: (data) => reactions.handle("notifyPeer", data.orderNo),
    })
    .build();
}

function placed({ orderNo, at }: { orderNo: number; at: number }): OrderPlaced {
  return {
    id: `order-event-${orderNo}`,
    aggregateId: "order-1",
    aggregateType: "order",
    tenantId,
    type: ORDER_PLACED,
    version: "2026-12-15",
    createdAt: at,
    occurredAt: at,
    data: { orderNo },
  };
}

describe("a subscriber's spent job (real Group Queue)", () => {
  let redis: Redis;
  let runtimes: EventSourcing[] = [];

  beforeAll(() => {
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      { maxRetriesPerRequest: 0 },
    );
  });

  afterEach(async () => {
    await Promise.all(runtimes.map((runtime) => runtime.close().catch(() => {})));
    runtimes = [];
    // Scoped to this suite's own keys, never flushdb().
    const keys = await redis.keys(`{${KEY_NAMESPACE}/*`);
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await redis.quit();
  });

  /** Orders 1 (poison) then 2 on one aggregate, handled by a worker over a real queue. */
  async function placeTwoOrders(reactions: Reactions) {
    const queueName = `${KEY_NAMESPACE}/${randomUUID().slice(0, 8)}`;
    const runtime = new EventSourcing({
      eventStore: EventStoreMemory.createForTesting(),
      queueName,
      queueFactory: createEventingGroupQueueFactory({
        dependencies: { redis },
        listedConsumer: true,
      }),
    });
    runtimes.push(runtime);
    const orders = runtime.register(ordersPipeline(reactions));
    runtime.register(watchersPipeline(reactions));
    runtime.startConsumers();
    await runtime.globalQueue?.waitUntilReady();
    const at = nowEpochMs() - 60_000;
    await orders.service.storeEvents(
      [placed({ orderNo: POISON_ORDER, at }), placed({ orderNo: 2, at: at + 1 })],
      { tenantId },
    );
    // The group queue hash-tags its name, so every key of one queue lands on one slot.
    return { keyPrefix: `{${queueName}}:gq:` };
  }

  const groupOf = (groups: string[], subscriber: string) =>
    groups.find((group) => group.includes(`/${subscriber}/`));

  describe("given subscribers that declare dead-letter and one that declares nothing", () => {
    describe("when the first event fails non-retryably in every subscriber", () => {
      /** @scenario "A subscriber that dead-letters keeps its group flowing past a refused job" */
      it("dead-letters it, handles the next event, and blocks only the undeclared subscriber", async () => {
        const reactions = new Reactions();
        const { keyPrefix } = await placeTwoOrders(reactions);

        await vi.waitFor(
          () =>
            expect(reactions.handled.toSorted()).toEqual([
              "notifyEvent:2",
              "notifyFold:2",
              "notifyPeer:2",
            ]),
          { timeout: 20_000, interval: 100 },
        );
        await vi.waitFor(
          async () => expect(await redis.smembers(`${keyPrefix}blocked`)).toHaveLength(1),
          { timeout: 20_000, interval: 100 },
        );

        const blocked = await redis.smembers(`${keyPrefix}blocked`);
        expect(groupOf(blocked, "auditEvent")).toBeDefined();
        const deadLettered = await redis.smembers(dlqIndexKey(keyPrefix));
        expect(deadLettered).toHaveLength(3);
        for (const subscriber of ["notifyFold", "notifyEvent", "watchers.notifyPeer"]) {
          const groupId = groupOf(deadLettered, subscriber);
          expect(groupId, subscriber).toBeDefined();
          const dlq = dlqGroupKeys({ keyPrefix, groupId: groupId! });
          expect(await redis.zcard(dlq.jobs)).toBe(1);
          const [stored] = await redis.hvals(dlq.data);
          const job = await decodeJobEnvelope({ value: stored!, readMode: "peek" });
          expect(deadLetteredOrderNo.parse(job), subscriber).toBe(POISON_ORDER);
        }
      });
    });
  });

  describe("given a dead-lettered subscriber job whose cause is fixed", () => {
    describe("when the operator redrives its group", () => {
      /** @scenario "A dead-lettered subscriber job is redriven by the operator" */
      it("runs the job and takes the group out of the dead-letter queue", async () => {
        const reactions = new Reactions();
        const { keyPrefix } = await placeTwoOrders(reactions);
        await vi.waitFor(async () => expect(await redis.scard(dlqIndexKey(keyPrefix))).toBe(3), {
          timeout: 20_000,
          interval: 100,
        });
        const groupId = groupOf(await redis.smembers(dlqIndexKey(keyPrefix)), "notifyEvent")!;

        reactions.fixed = true;
        const dlq = dlqGroupKeys({ keyPrefix, groupId });
        const redriven = await new CachedLuaScript(REPLAY_FROM_DLQ_LUA).run(
          redis,
          9,
          dlq.jobs,
          dlq.data,
          dlq.error,
          `${keyPrefix}group:${groupId}:jobs`,
          `${keyPrefix}group:${groupId}:data`,
          `${keyPrefix}ready`,
          `${keyPrefix}signal`,
          dlqIndexKey(keyPrefix),
          `${keyPrefix}stats:total-pending`,
          groupId,
          String(nowEpochMs()),
        );

        expect(Number(redriven)).toBe(1);
        await vi.waitFor(() => expect(reactions.handled).toContain("notifyEvent:1"), {
          timeout: 20_000,
          interval: 100,
        });
        expect(await redis.sismember(dlqIndexKey(keyPrefix), groupId)).toBe(0);
      });
    });
  });
});
