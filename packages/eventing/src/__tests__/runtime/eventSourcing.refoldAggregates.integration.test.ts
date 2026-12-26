/**
 * @vitest-environment node
 * A rebuild after an erase on a real Group Queue and fold cache (ADR-217 §12). Needs Redis at
 * LANGWATCH_TEST_REDIS_URL, else REDIS_URL, else localhost:6379.
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { GroupQueueContext, GroupQueueContextMetadata } from "@langwatch/group-queue";
import IORedis, { type Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { defineAggregate } from "../../domain/definitions.ts";
import { createTenantId } from "../../domain/tenantId.ts";
import { EventSourcing } from "../../eventSourcing.ts";
import { definePipeline } from "../../pipeline/staticBuilder.ts";
import { decodeFoldCacheEntry } from "../../projections/foldCache/foldCacheEntry.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
  FoldStateRead,
} from "../../projections/foldProjection.types.ts";
import { RedisCachedFoldStore } from "../../projections/redisCachedFoldStore.ts";
import { createEventingGroupQueueFactory } from "../../queues/groupQueueFactory.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";

const SPAN = "lw.test.session_span";
const spanSchema = testEventSchema(SPAN, z.object({ traceId: z.string() }));
type Span = z.infer<typeof spanSchema>;
interface SessionState {
  traceIds: string[];
  lastEventOccurredAt: number;
  UpdatedAt: number;
}

const tenant = "project-1";
const tenantId = createTenantId(tenant);
const KEY_NAMESPACE = "test/refold";

/** The process's log context, as the worker carries it onto a job: it names the refold's list. */
class JobContext implements GroupQueueContext {
  readonly storage = new AsyncLocalStorage<GroupQueueContextMetadata>();

  capture(): GroupQueueContextMetadata | undefined {
    return this.storage.getStore();
  }

  run<T>(metadata: GroupQueueContextMetadata | undefined, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(metadata ?? {}, operation);
  }
}

/** The durable tier: one row per session, deletable, as a fold row store with delete is. */
class SessionRows implements FoldProjectionStore<SessionState> {
  readonly rows = new Map<string, SessionState>();

  async store(state: SessionState, context: { aggregateId: string }): Promise<void> {
    this.rows.set(context.aggregateId, state);
  }

  async get(aggregateId: string): Promise<FoldStateRead<SessionState>> {
    const state = this.rows.get(aggregateId);
    return state ? { kind: "folded", state } : { kind: "empty" };
  }

  async delete(aggregateId: string): Promise<void> {
    this.rows.delete(aggregateId);
  }
}

function sessionFold(
  store: FoldProjectionStore<SessionState>,
): FoldProjectionDefinition<SessionState, Span> & { name: "sessions" } {
  return {
    name: "sessions",
    version: "2026-12-02",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [SPAN],
    init: () => ({ traceIds: [], lastEventOccurredAt: 0, UpdatedAt: 0 }),
    apply: (state, event) => ({
      traceIds: [...state.traceIds, event.data.traceId],
      lastEventOccurredAt: Math.max(state.lastEventOccurredAt, event.occurredAt ?? 0),
      UpdatedAt: state.UpdatedAt + 1,
    }),
    store,
  };
}

function span({ id, traceId, at }: { id: string; traceId: string; at: number }): Span {
  return {
    id,
    aggregateId: "session-1",
    aggregateType: "session",
    tenantId,
    type: SPAN,
    version: "2026-12-02",
    createdAt: at,
    occurredAt: at,
    data: { traceId },
  };
}

describe("rebuilding a fold's aggregate after an erase (real Group Queue)", () => {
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
    const keys = [
      ...(await redis.keys(`{${KEY_NAMESPACE}/*`)),
      ...(await redis.keys(`fold:${KEY_NAMESPACE}/*`)),
    ];
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await redis.quit();
  });

  async function sessionsHolding(traceIds: string[]) {
    const rows = new SessionRows();
    const cachePrefix = `${KEY_NAMESPACE}/${randomUUID().slice(0, 8)}`;
    const cached = new RedisCachedFoldStore(rows, redis, { keyPrefix: cachePrefix });
    const eventStore = EventStoreMemory.createForTesting();
    const runtime = new EventSourcing({
      eventStore,
      queueName: `${KEY_NAMESPACE}/${randomUUID().slice(0, 8)}`,
      queueFactory: createEventingGroupQueueFactory({
        dependencies: { redis, context: new JobContext() },
        listedConsumer: true,
      }),
    });
    runtimes.push(runtime);
    const registered = runtime.register(
      definePipeline({ name: "sessions", aggregate: defineAggregate({ type: "session" }) })
        .withEvents([spanSchema])
        .withClickHouseFoldProjection(sessionFold(cached))
        .build(),
    );
    runtime.startConsumers();
    await runtime.globalQueue?.waitUntilReady();
    await registered.service.storeEvents(
      traceIds.map((traceId, index) => span({ id: `e${index}`, traceId, at: 1000 + index })),
      { tenantId },
    );
    await vi.waitFor(() => expect(rows.rows.get("session-1")?.traceIds).toHaveLength(3), {
      timeout: 15_000,
      interval: 50,
    });
    const cachedState = async () => {
      const raw = await redis.get(`fold:${cachePrefix}:${tenant}:session-1`);
      return raw === null ? null : decodeFoldCacheEntry<SessionState>(raw).state;
    };
    return { runtime, eventStore, rows, cachedState };
  }

  describe("given an erase took one of the aggregate's events", () => {
    /** @scenario "A rebuild refolds an aggregate from the events left after an erase" */
    it("refolds the row and the cache from the events left before returning", async () => {
      const { runtime, eventStore, rows, cachedState } = await sessionsHolding([
        "trace-a",
        "trace-erased",
        "trace-b",
      ]);
      expect((await cachedState())?.traceIds).toEqual(["trace-a", "trace-erased", "trace-b"]);
      const queued = vi.spyOn(runtime.globalQueue!, "sendBatch");

      await eventStore.eraseAggregates({
        tenantId: tenant,
        aggregateType: "session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: ["trace-erased"],
      });
      await runtime.refoldAggregates({
        pipeline: "sessions",
        tenantId: tenant,
        aggregateIds: ["session-1"],
        erasureId: "erasure-1",
      });

      expect(rows.rows.get("session-1")?.traceIds).toEqual(["trace-a", "trace-b"]);
      expect((await cachedState())?.traceIds).toEqual(["trace-a", "trace-b"]);
      const jobTypes = queued.mock.calls.flatMap(([envelopes]) =>
        envelopes.map((envelope) => envelope.__jobType),
      );
      expect(jobTypes).toEqual(["projectionRefold"]);
      // An erasure's refold is owed work: the tenant backlog bound never refuses it (ADR-093).
      expect(queued.mock.calls.map(([, options]) => options?.exemptFromBacklogBound)).toEqual([
        true,
      ]);
    });
  });

  describe("given an erase took all of the aggregate's events", () => {
    /** @scenario "A rebuild of an aggregate with no events left deletes its fold row" */
    it("deletes the row and the cache entry before returning", async () => {
      const { runtime, eventStore, rows, cachedState } = await sessionsHolding([
        "trace-erased",
        "trace-erased",
        "trace-erased",
      ]);

      await eventStore.eraseAggregates({
        tenantId: tenant,
        aggregateType: "session",
        aggregateIds: ["session-1"],
        traceIdPath: ["traceId"],
        traceIds: ["trace-erased"],
      });
      await runtime.refoldAggregates({
        pipeline: "sessions",
        tenantId: tenant,
        aggregateIds: ["session-1"],
        erasureId: "erasure-1",
      });

      expect(rows.rows.has("session-1")).toBe(false);
      expect(await cachedState()).toBeNull();
    });
  });
});
