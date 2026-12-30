import { describe, expect, it, vi } from "vitest";

import { createTenantId } from "../../domain/tenantId.ts";
import { MemoryFoldStore } from "../../projections/__tests__/memoryFoldStore.fixture.ts";
import type {
  FoldProjectionDefinition,
  FoldProjectionStore,
} from "../../projections/foldProjection.types.ts";
import type { MapProjectionDefinition } from "../../projections/mapProjection.types.ts";
import type { RetentionPolicy, RetentionPolicyResolver } from "../../runtime.types.ts";
import type { ReplayEvent } from "../replayEventSource.ts";
import { FoldAccumulator, MapAccumulator, replayEvents } from "../replayExecutor.ts";

const TEST_SPAN_RECEIVED_EVENT_TYPE = "test.trace.span_received";

type Totals = { total: number; count: number };

/**
 * Helper: create a simple test fold projection with a spy store.
 * The store has `storeBatch` so replayEvents will use batch writes.
 */
function createTestProjection(opts?: {
  keyFn?: (event: any) => string;
  store?: FoldProjectionStore<Totals>;
}) {
  const storeBatchSpy = vi.fn().mockResolvedValue(undefined);

  const projection: FoldProjectionDefinition<{ total: number; count: number }, any> = {
    name: "testProjection",
    version: "2025-01-01",
    LastEventOccurredAtKey: "LastEventOccurredAt",
    eventTypes: ["test.event"],
    init: () => ({ total: 0, count: 0 }),
    apply: (state, event) => ({
      total: state.total + (event.data?.value ?? 0),
      count: state.count + 1,
    }),
    store: opts?.store ?? {
      store: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue({ kind: "empty" }),
      storeBatch: storeBatchSpy,
    },
    ...(opts?.keyFn ? { key: opts.keyFn } : {}),
  };

  return { projection, storeBatchSpy };
}

/** Helper: create a ReplayEvent with sensible defaults. */
function makeEvent(overrides: Partial<ReplayEvent> = {}): ReplayEvent {
  const id = `evt-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  return {
    id,
    aggregateId: "agg-1",
    aggregateType: "test",
    tenantId: "tenant-1",
    createdAt: now,
    timestamp: now,
    occurredAt: now,
    type: "test.event",
    version: "2025-01-01",
    idempotencyKey: id,
    data: { value: 10 },
    ...overrides,
  };
}

describe("replayEvents", () => {
  /** @scenario "Replay rebuilds projections without repeating subscribers" */
  it("folds events into accumulated state", async () => {
    const { projection, storeBatchSpy } = createTestProjection();
    const events = [
      makeEvent({ data: { value: 10 } }),
      makeEvent({ data: { value: 20 } }),
      makeEvent({ data: { value: 30 } }),
    ];

    const processed = await replayEvents({ projection, events });

    expect(processed).toBe(3);
    expect(storeBatchSpy).toHaveBeenCalledOnce();
    const batch = storeBatchSpy.mock.calls[0]![0] as {
      state: { total: number; count: number };
      context: { aggregateId: string; tenantId: string; key: string };
    }[];
    expect(batch).toHaveLength(1); // One aggregate -> one entry
    expect(batch[0]!.state).toEqual({ total: 60, count: 3 });
  });

  it("calls onEvent callback for each event", async () => {
    const { projection } = createTestProjection();
    const onEvent = vi.fn();
    const events = [makeEvent(), makeEvent(), makeEvent()];

    await replayEvents({ projection, events, onEvent });

    expect(onEvent).toHaveBeenCalledTimes(3);
  });

  describe("when events span multiple aggregates", () => {
    it("produces separate state per aggregate", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      const events = [
        makeEvent({ aggregateId: "agg-A", data: { value: 10 } }),
        makeEvent({ aggregateId: "agg-B", data: { value: 20 } }),
        makeEvent({ aggregateId: "agg-A", data: { value: 30 } }),
      ];

      await replayEvents({ projection, events });

      // All events share the same tenantId, so storeBatch called once
      expect(storeBatchSpy).toHaveBeenCalledOnce();
      const batch = storeBatchSpy.mock.calls[0]![0] as {
        state: { total: number; count: number };
        context: { aggregateId: string; tenantId: string; key: string };
      }[];
      expect(batch).toHaveLength(2);

      const stateA = batch.find((e) => e.context.aggregateId === "agg-A");
      const stateB = batch.find((e) => e.context.aggregateId === "agg-B");
      expect(stateA!.state).toEqual({ total: 40, count: 2 });
      expect(stateB!.state).toEqual({ total: 20, count: 1 });
    });
  });

  describe("when events span multiple tenants", () => {
    it("isolates state by tenant even with same aggregateId", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      const events = [
        makeEvent({
          tenantId: "tenant-A",
          aggregateId: "shared-agg",
          data: { value: 10 },
        }),
        makeEvent({
          tenantId: "tenant-B",
          aggregateId: "shared-agg",
          data: { value: 100 },
        }),
        makeEvent({
          tenantId: "tenant-A",
          aggregateId: "shared-agg",
          data: { value: 20 },
        }),
      ];

      await replayEvents({ projection, events });

      // storeBatch called once per tenant (2 tenants)
      expect(storeBatchSpy).toHaveBeenCalledTimes(2);

      const allEntries = storeBatchSpy.mock.calls.flatMap(
        (call: unknown[]) =>
          call[0] as {
            state: { total: number; count: number };
            context: { aggregateId: string; tenantId: string };
          }[],
      );
      expect(allEntries).toHaveLength(2);

      const tenantAEntry = allEntries.find((e) => String(e.context.tenantId) === "tenant-A");
      const tenantBEntry = allEntries.find((e) => String(e.context.tenantId) === "tenant-B");

      expect(tenantAEntry!.state).toEqual({ total: 30, count: 2 });
      expect(tenantBEntry!.state).toEqual({ total: 100, count: 1 });
    });
  });

  describe("when projection has a custom key function", () => {
    it("groups events by custom key instead of aggregateId", async () => {
      const { projection, storeBatchSpy } = createTestProjection({
        keyFn: (event: ReplayEvent) => `custom-${(event.data as { group: string }).group}`,
      });
      const events = [
        makeEvent({
          aggregateId: "agg-1",
          data: { value: 10, group: "X" },
        }),
        makeEvent({
          aggregateId: "agg-2",
          data: { value: 20, group: "X" },
        }),
        makeEvent({
          aggregateId: "agg-3",
          data: { value: 30, group: "Y" },
        }),
      ];

      await replayEvents({ projection, events });

      expect(storeBatchSpy).toHaveBeenCalledOnce();
      const batch = storeBatchSpy.mock.calls[0]![0] as {
        state: { total: number; count: number };
        context: { key: string };
      }[];
      expect(batch).toHaveLength(2); // Two custom keys: custom-X and custom-Y

      const groupX = batch.find((e) => e.context.key === "custom-X");
      const groupY = batch.find((e) => e.context.key === "custom-Y");
      expect(groupX!.state).toEqual({ total: 30, count: 2 });
      expect(groupY!.state).toEqual({ total: 30, count: 1 });
    });
  });

  describe("when events list is empty", () => {
    it("returns zero processed and skips store", async () => {
      const { projection, storeBatchSpy } = createTestProjection();

      const processed = await replayEvents({ projection, events: [] });

      expect(processed).toBe(0);
      expect(storeBatchSpy).not.toHaveBeenCalled();
    });
  });

  describe("when writeBatchSize is smaller than entries", () => {
    it("chunks store calls by writeBatchSize", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      // Create events for 5 different aggregates (same tenant)
      const events = Array.from({ length: 5 }, (_, i) =>
        makeEvent({ aggregateId: `agg-${i}`, data: { value: i * 10 } }),
      );

      await replayEvents({ projection, events, writeBatchSize: 2 });

      // 5 entries in one tenant / batch of 2 = 3 calls (2 + 2 + 1)
      expect(storeBatchSpy).toHaveBeenCalledTimes(3);
      expect(storeBatchSpy.mock.calls[0]![0]).toHaveLength(2);
      expect(storeBatchSpy.mock.calls[1]![0]).toHaveLength(2);
      expect(storeBatchSpy.mock.calls[2]![0]).toHaveLength(1);
    });
  });

  describe("when replaying resets state from init()", () => {
    /** @scenario the event log is read only for a deliberate rebuild */
    /** @scenario "Replay never re-runs side effects" */
    it("always starts from init state, never loads existing", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      const events = [makeEvent({ data: { value: 5 } }), makeEvent({ data: { value: 7 } })];

      await replayEvents({ projection, events });

      const batch = storeBatchSpy.mock.calls[0]![0] as {
        state: { total: number; count: number };
      }[];
      // State is init() + both events, NOT loaded from store.get()
      expect(batch[0]!.state).toEqual({ total: 12, count: 2 });
      // store.get was never called (replay rebuilds from scratch)
      expect(projection.store.get).not.toHaveBeenCalled();
    });
  });
});

describe("FoldAccumulator", () => {
  it("accumulates events incrementally and flushes", async () => {
    const { projection, storeBatchSpy } = createTestProjection();
    const accumulator = new FoldAccumulator(projection);

    accumulator.apply(makeEvent({ data: { value: 10 } }));
    accumulator.apply(makeEvent({ data: { value: 20 } }));
    accumulator.apply(makeEvent({ data: { value: 30 } }));

    expect(accumulator.processed).toBe(3);
    expect(storeBatchSpy).not.toHaveBeenCalled();

    await accumulator.flush();

    expect(storeBatchSpy).toHaveBeenCalledOnce();
    const batch = storeBatchSpy.mock.calls[0]![0] as {
      state: { total: number; count: number };
    }[];
    expect(batch[0]!.state).toEqual({ total: 60, count: 3 });
  });

  describe("when it flushes into a fold store", () => {
    const rowOf = ({
      store,
      aggregateId,
    }: {
      store: MemoryFoldStore<Totals>;
      aggregateId: string;
    }) => store.versionsOf({ tenantId: createTenantId("tenant-1"), aggregateId });

    it("stores every row it writes as a replay write", async () => {
      const store = new MemoryFoldStore<Totals>();
      const accumulator = new FoldAccumulator(createTestProjection({ store }).projection);

      accumulator.apply(makeEvent({ aggregateId: "agg-A", id: "a", idempotencyKey: "k-a" }));
      accumulator.apply(makeEvent({ aggregateId: "agg-B", id: "b", idempotencyKey: "k-b" }));
      await accumulator.flush();

      expect(rowOf({ store, aggregateId: "agg-A" })).toEqual([
        { state: { total: 10, count: 1 }, appliedEventIds: ["k-a"], isReplay: true },
      ]);
      expect(rowOf({ store, aggregateId: "agg-B" })).toEqual([
        { state: { total: 10, count: 1 }, appliedEventIds: ["k-b"], isReplay: true },
      ]);
    });

    it("stores each key's folded events as its applied set, newest arrival last", async () => {
      const store = new MemoryFoldStore<Totals>();
      const accumulator = new FoldAccumulator(createTestProjection({ store }).projection);

      accumulator.apply(makeEvent({ id: "late", idempotencyKey: "k-late", createdAt: 3 }));
      accumulator.apply(makeEvent({ id: "early", idempotencyKey: "", createdAt: 1 }));
      accumulator.apply(makeEvent({ aggregateId: "agg-B", id: "other", idempotencyKey: "k-b" }));
      await accumulator.flush();

      expect(rowOf({ store, aggregateId: "agg-1" })).toEqual([
        { state: { total: 20, count: 2 }, appliedEventIds: ["early", "k-late"], isReplay: true },
      ]);
      expect(rowOf({ store, aggregateId: "agg-B" })).toEqual([
        { state: { total: 10, count: 1 }, appliedEventIds: ["k-b"], isReplay: true },
      ]);
    });

    it("stores only the newest 1,000 of a long history as the applied set", async () => {
      const store = new MemoryFoldStore<Totals>();
      const accumulator = new FoldAccumulator(createTestProjection({ store }).projection);

      for (let i = 0; i < 2_500; i++) {
        accumulator.apply(makeEvent({ id: `e${i}`, idempotencyKey: `k${i}`, createdAt: i }));
      }
      await accumulator.flush();

      const newest = Array.from({ length: 1_000 }, (_, i) => `k${1_500 + i}`);
      expect(rowOf({ store, aggregateId: "agg-1" })).toEqual([
        { state: { total: 25_000, count: 2_500 }, appliedEventIds: newest, isReplay: true },
      ]);
    });
  });

  it("isolates state by tenant when fed interleaved events", async () => {
    const { projection, storeBatchSpy } = createTestProjection();
    const accumulator = new FoldAccumulator(projection);

    // Simulate interleaved events from two tenants (like streaming from CH)
    accumulator.apply(makeEvent({ tenantId: "t-A", aggregateId: "agg-1", data: { value: 10 } }));
    accumulator.apply(
      makeEvent({
        tenantId: "t-B",
        aggregateId: "agg-1",
        data: { value: 100 },
      }),
    );
    accumulator.apply(makeEvent({ tenantId: "t-A", aggregateId: "agg-1", data: { value: 20 } }));

    await accumulator.flush();

    const allEntries = storeBatchSpy.mock.calls.flatMap(
      (call: unknown[]) =>
        call[0] as {
          state: { total: number };
          context: { tenantId: string };
        }[],
    );
    expect(allEntries).toHaveLength(2);

    const tA = allEntries.find((e) => String(e.context.tenantId) === "t-A");
    const tB = allEntries.find((e) => String(e.context.tenantId) === "t-B");
    expect(tA!.state).toEqual({ total: 30, count: 2 });
    expect(tB!.state).toEqual({ total: 100, count: 1 });
  });

  describe("when no events are applied", () => {
    it("skips store on flush", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      const accumulator = new FoldAccumulator(projection);

      await accumulator.flush();

      expect(accumulator.processed).toBe(0);
      expect(storeBatchSpy).not.toHaveBeenCalled();
    });
  });

  describe("when fed events of types this projection does not declare", () => {
    it("ignores them so co-discovered fold + map aggregates do not corrupt state", async () => {
      // Optimized replay loads events for the union of all projections'
      // event types per aggregate (one CH query per tenant). Each accumulator
      // must drop events outside its own declared types — otherwise a fold
      // co-discovered with a map projection will fold events it never
      // accepted, corrupting state.
      const { projection, storeBatchSpy } = createTestProjection();
      const accumulator = new FoldAccumulator(projection);

      accumulator.apply(makeEvent({ type: "test.event", data: { value: 10 } }));
      accumulator.apply(makeEvent({ type: "unrelated.event", data: { value: 999 } }));
      accumulator.apply(makeEvent({ type: "test.event", data: { value: 20 } }));

      expect(accumulator.processed).toBe(2);

      await accumulator.flush();

      const batch = storeBatchSpy.mock.calls[0]![0] as {
        state: { total: number; count: number };
      }[];
      expect(batch[0]!.state).toEqual({ total: 30, count: 2 });
    });
  });
});

function createTestMapProjection(opts?: { eventTypes?: string[] }) {
  const bulkAppendSpy = vi.fn().mockResolvedValue(undefined);
  const appendSpy = vi.fn().mockResolvedValue(undefined);

  const projection: MapProjectionDefinition<{ doubled: number }, any> = {
    name: "testMapProjection",
    eventTypes: opts?.eventTypes ?? ["test.event"],
    map: (event: any) => ({ doubled: (event.data?.value ?? 0) * 2 }),
    store: {
      append: appendSpy,
      bulkAppend: bulkAppendSpy,
    },
  };

  return { projection, bulkAppendSpy, appendSpy };
}

describe("MapAccumulator", () => {
  it("buffers records and flushes via bulkAppend", async () => {
    const { projection, bulkAppendSpy } = createTestMapProjection();
    const acc = new MapAccumulator(projection);

    acc.apply(makeEvent({ data: { value: 5 } }));
    acc.apply(makeEvent({ data: { value: 10 } }));
    acc.apply(makeEvent({ data: { value: 15 } }));

    expect(acc.processed).toBe(3);
    expect(bulkAppendSpy).not.toHaveBeenCalled();

    await acc.flush();

    expect(bulkAppendSpy).toHaveBeenCalledOnce();
    const records = bulkAppendSpy.mock.calls[0]![0] as {
      doubled: number;
    }[];
    expect(records).toEqual([{ doubled: 10 }, { doubled: 20 }, { doubled: 30 }]);
  });

  describe("when event type does not match", () => {
    it("skips non-matching events", async () => {
      const { projection, bulkAppendSpy } = createTestMapProjection({
        eventTypes: ["test.event"],
      });
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ type: "other.event", data: { value: 100 } }));
      acc.apply(makeEvent({ type: "test.event", data: { value: 5 } }));

      expect(acc.processed).toBe(1);

      await acc.flush();

      const records = bulkAppendSpy.mock.calls[0]![0] as {
        doubled: number;
      }[];
      expect(records).toEqual([{ doubled: 10 }]);
    });
  });

  describe("when map returns null", () => {
    it("skips null records", async () => {
      const appendSpy = vi.fn().mockResolvedValue(undefined);
      const projection: MapProjectionDefinition<{ doubled: number }, any> = {
        name: "nullMap",
        eventTypes: ["test.event"],
        map: (event: any) =>
          (event.data?.value ?? 0) > 10 ? { doubled: (event.data?.value ?? 0) * 2 } : null,
        store: {
          append: appendSpy,
          bulkAppend: vi.fn().mockResolvedValue(undefined),
        },
      };
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ data: { value: 5 } }));
      acc.apply(makeEvent({ data: { value: 20 } }));

      expect(acc.processed).toBe(1);

      await acc.flush();

      const bulkSpy = projection.store.bulkAppend as ReturnType<typeof vi.fn>;
      const records = bulkSpy.mock.calls[0]![0] as { doubled: number }[];
      expect(records).toEqual([{ doubled: 40 }]);
    });
  });

  describe("when events span multiple tenants", () => {
    it("groups records by tenant for separate bulk inserts", async () => {
      const { projection, bulkAppendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 1 } }));
      acc.apply(makeEvent({ tenantId: "t-B", data: { value: 2 } }));
      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 3 } }));

      await acc.flush();

      expect(bulkAppendSpy).toHaveBeenCalledTimes(2);

      const byTenant = new Map<string, { doubled: number }[]>();
      for (const [records, context] of bulkAppendSpy.mock.calls as [
        { doubled: number }[],
        { tenantId: string },
      ][]) {
        byTenant.set(String(context.tenantId), records);
      }
      expect(byTenant.get("t-A")).toEqual([{ doubled: 2 }, { doubled: 6 }]);
      expect(byTenant.get("t-B")).toEqual([{ doubled: 4 }]);
    });
  });

  describe("when events span multiple aggregates of one tenant", () => {
    it("flushes them in a single tenant-scoped bulkAppend call, never one per aggregate", async () => {
      // Regression: drain used to group buffered records per AGGREGATE and
      // sequentially await one bulkAppend per group. For spanStorage the
      // aggregate is a single trace, so a 1000-aggregate replay batch
      // degenerated into ~1000 sequential awaited ClickHouse INSERTs.
      const { projection, bulkAppendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ aggregateId: "agg-A", data: { value: 1 } }));
      acc.apply(makeEvent({ aggregateId: "agg-B", data: { value: 2 } }));
      acc.apply(makeEvent({ aggregateId: "agg-A", data: { value: 3 } }));

      await acc.flush();

      expect(bulkAppendSpy).toHaveBeenCalledTimes(1);

      const [records, context] = bulkAppendSpy.mock.calls[0]! as [
        { doubled: number }[],
        { tenantId: string; aggregateId?: string },
      ];
      expect(records).toEqual([{ doubled: 2 }, { doubled: 4 }, { doubled: 6 }]);
      // The context is tenant-scoped: no single aggregateId can describe a
      // multi-aggregate chunk, so the contract no longer carries one.
      expect(String(context.tenantId)).toBe("tenant-1");
      expect(context.aggregateId).toBeUndefined();
    });
  });

  describe("when store has no bulkAppend", () => {
    it("falls back to sequential append calls preserving per-event context", async () => {
      const appendSpy = vi.fn().mockResolvedValue(undefined);
      const projection: MapProjectionDefinition<{ doubled: number }, any> = {
        name: "noBulk",
        eventTypes: ["test.event"],
        map: (event: any) => ({ doubled: (event.data?.value ?? 0) * 2 }),
        store: { append: appendSpy },
      };
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ aggregateId: "agg-A", data: { value: 5 } }));
      acc.apply(makeEvent({ aggregateId: "agg-B", data: { value: 10 } }));

      await acc.flush();

      expect(appendSpy).toHaveBeenCalledTimes(2);
      expect(appendSpy.mock.calls[0]![0]).toEqual({ doubled: 10 });
      expect(appendSpy.mock.calls[1]![0]).toEqual({ doubled: 20 });
      // Each append fallback call must carry the originating event's
      // aggregateId — stores keying off context.aggregateId would diverge
      // from the non-optimized replay path otherwise.
      expect(appendSpy.mock.calls[0]![1]).toMatchObject({
        aggregateId: "agg-A",
      });
      expect(appendSpy.mock.calls[1]![1]).toMatchObject({
        aggregateId: "agg-B",
        isReplay: true,
      });
    });
  });

  describe("when writeBatchSize chunks the output", () => {
    it("splits bulk writes by writeBatchSize", async () => {
      const { projection, bulkAppendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection);

      for (let i = 0; i < 5; i++) {
        acc.apply(makeEvent({ data: { value: i } }));
      }

      await acc.flush(2);

      // 5 records / batch of 2 = 3 calls (2 + 2 + 1)
      expect(bulkAppendSpy).toHaveBeenCalledTimes(3);
      expect(bulkAppendSpy.mock.calls[0]![0]).toHaveLength(2);
      expect(bulkAppendSpy.mock.calls[1]![0]).toHaveLength(2);
      expect(bulkAppendSpy.mock.calls[2]![0]).toHaveLength(1);
    });
  });

  describe("when buffered records reach the configured writeBatchSize", () => {
    it("flushes full chunks via drainIfNeeded during the stream, before flush() is called", async () => {
      // `apply` is synchronous (push only); the streaming driver awaits
      // `drainIfNeeded()` after each apply, which is a no-op until the buffer
      // reaches writeBatchSize — mirrored here.
      const { projection, bulkAppendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection, { writeBatchSize: 2 });

      acc.apply(makeEvent({ data: { value: 1 } }));
      expect(acc.drainIfNeeded()).toBeUndefined();
      expect(bulkAppendSpy).not.toHaveBeenCalled();

      acc.apply(makeEvent({ data: { value: 2 } }));
      await acc.drainIfNeeded();
      expect(bulkAppendSpy).toHaveBeenCalledTimes(1);

      acc.apply(makeEvent({ data: { value: 3 } }));
      await acc.drainIfNeeded();
      acc.apply(makeEvent({ data: { value: 4 } }));
      await acc.drainIfNeeded();
      expect(bulkAppendSpy).toHaveBeenCalledTimes(2);

      acc.apply(makeEvent({ data: { value: 5 } }));
      await acc.drainIfNeeded();
      await acc.flush();

      expect(bulkAppendSpy).toHaveBeenCalledTimes(3);
      const allRecords = bulkAppendSpy.mock.calls.flatMap(
        (call: unknown[]) => call[0] as { doubled: number }[],
      );
      expect(allRecords).toEqual([
        { doubled: 2 },
        { doubled: 4 },
        { doubled: 6 },
        { doubled: 8 },
        { doubled: 10 },
      ]);

      // A second flush must not re-write already-flushed records.
      await acc.flush();
      expect(bulkAppendSpy).toHaveBeenCalledTimes(3);
    });

    it("chunks incremental writes across aggregates instead of splitting per aggregate", async () => {
      const { projection, bulkAppendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection, { writeBatchSize: 2 });

      acc.apply(makeEvent({ aggregateId: "agg-A", data: { value: 1 } }));
      await acc.drainIfNeeded();
      acc.apply(makeEvent({ aggregateId: "agg-B", data: { value: 2 } }));
      await acc.drainIfNeeded();

      // Incremental write fired: ONE tenant-scoped call carrying both
      // aggregates' records — not one call per aggregate.
      expect(bulkAppendSpy).toHaveBeenCalledTimes(1);
      const [records, context] = bulkAppendSpy.mock.calls[0]! as [
        { doubled: number }[],
        { tenantId: string },
      ];
      expect(records).toEqual([{ doubled: 2 }, { doubled: 4 }]);
      expect(String(context.tenantId)).toBe("tenant-1");
    });
  });

  describe("when no events are applied", () => {
    it("skips store on flush", async () => {
      const { projection, bulkAppendSpy, appendSpy } = createTestMapProjection();
      const acc = new MapAccumulator(projection);

      await acc.flush();

      expect(acc.processed).toBe(0);
      expect(bulkAppendSpy).not.toHaveBeenCalled();
      expect(appendSpy).not.toHaveBeenCalled();
    });
  });

  // Regression: map replay used to transform the RAW event, so replayed
  // spans/logs kept oversized full content instead of the previews live
  // dispatch produces. Events now arrive at the accumulators already leaned —
  // rowToEvent leans once at materialization; that contract is pinned in
  // replayEventLoader.unit.test.ts ("leans oversized IO attributes …").
  describe("when a map event carries an oversized IO attribute", () => {
    it("maps the pre-leaned event as delivered, matching live dispatch parity", async () => {
      const bulkAppendSpy = vi.fn().mockResolvedValue(undefined);
      const projection: MapProjectionDefinition<{ outLen: number }, any> = {
        name: "spanOutputLen",
        eventTypes: [TEST_SPAN_RECEIVED_EVENT_TYPE],
        map: (event: any) => {
          const attrs = event.data?.span?.attributes ?? [];
          const out =
            attrs.find((a: any) => a.key === "langwatch.output")?.value?.stringValue ?? "";
          return { outLen: out.length };
        },
        store: { append: vi.fn(), bulkAppend: bulkAppendSpy },
      };
      const acc = new MapAccumulator(projection);

      const preview = "x".repeat(1_000); // what rowToEvent's lean delivers
      acc.apply(
        makeEvent({
          type: TEST_SPAN_RECEIVED_EVENT_TYPE,
          data: {
            span: {
              attributes: [{ key: "langwatch.output", value: { stringValue: preview } }],
            },
          },
        }),
      );
      await acc.flush();

      const record = bulkAppendSpy.mock.calls[0]![0][0] as { outLen: number };
      expect(record.outLen).toBe(preview.length);
    });
  });
});

// #3: replay contexts previously omitted retentionPolicy, so replay-rebuilt
// rows fell back to the store default regardless of the tenant's policy. Both
// accumulators must resolve retention per tenant and stamp it on write contexts.
describe("retention policy on replay write contexts", () => {
  const retention: RetentionPolicy = { traces: 42 };

  function makeResolver(): RetentionPolicyResolver & {
    resolve: ReturnType<typeof vi.fn>;
  } {
    return { resolve: vi.fn().mockResolvedValue(retention) };
  }

  describe("MapAccumulator", () => {
    it("stamps the resolved retention policy on the bulkAppend context", async () => {
      const bulkAppendSpy = vi.fn().mockResolvedValue(undefined);
      const projection: MapProjectionDefinition<{ doubled: number }, any> = {
        name: "m",
        eventTypes: ["test.event"],
        map: (event: any) => ({ doubled: (event.data?.value ?? 0) * 2 }),
        store: { append: vi.fn(), bulkAppend: bulkAppendSpy },
      };
      const resolver = makeResolver();
      const acc = new MapAccumulator(projection, {
        retentionResolver: resolver,
      });

      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 5 } }));
      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 6 } }));
      await acc.flush();

      const context = bulkAppendSpy.mock.calls[0]![1] as {
        retentionPolicy?: RetentionPolicy;
      };
      expect(context.retentionPolicy).toBe(retention);
      // Cached: one resolve per tenant, not per event.
      expect(resolver.resolve).toHaveBeenCalledTimes(1);
      expect(resolver.resolve).toHaveBeenCalledWith("t-A");
    });

    it("leaves retentionPolicy null when no resolver is wired", async () => {
      const bulkAppendSpy = vi.fn().mockResolvedValue(undefined);
      const projection: MapProjectionDefinition<{ doubled: number }, any> = {
        name: "m",
        eventTypes: ["test.event"],
        map: (event: any) => ({ doubled: (event.data?.value ?? 0) * 2 }),
        store: { append: vi.fn(), bulkAppend: bulkAppendSpy },
      };
      const acc = new MapAccumulator(projection);

      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 5 } }));
      await acc.flush();

      const context = bulkAppendSpy.mock.calls[0]![1] as {
        retentionPolicy?: RetentionPolicy | null;
      };
      expect(context.retentionPolicy ?? null).toBeNull();
    });
  });

  describe("FoldAccumulator", () => {
    it("stamps the resolved retention policy on the storeBatch context", async () => {
      const { projection, storeBatchSpy } = createTestProjection();
      const resolver = makeResolver();
      const acc = new FoldAccumulator(projection, {
        retentionResolver: resolver,
      });

      acc.apply(makeEvent({ tenantId: "t-A", data: { value: 10 } }));
      await acc.flush();

      const batch = storeBatchSpy.mock.calls[0]![0] as {
        context: { retentionPolicy?: RetentionPolicy };
      }[];
      expect(batch[0]!.context.retentionPolicy).toBe(retention);
      expect(resolver.resolve).toHaveBeenCalledWith("t-A");
    });
  });
});
