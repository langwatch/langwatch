import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import {
  createMockAppendStore,
  createMockMapProjectionDefinition,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import type { EventKeyHolder } from "../../stores/repositories/eventRepository.types.ts";
import { MapProjectionExecutor } from "../mapProjectionExecutor.ts";
import type { ProjectionStoreContext } from "../projectionStoreContext.ts";

/**
 * `options.dedupeByIdempotencyKey` — guards additive map sinks against
 * duplicate deliveries: the event log is at-least-once, so a client
 * re-report's second event would otherwise land another increment.
 */
describe("MapProjectionExecutor dedupeByIdempotencyKey", () => {
  const tenantId = createTestTenantId();
  let executor: MapProjectionExecutor;

  const context: ProjectionStoreContext = {
    aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
    tenantId,
  };

  function makeEvent(id: string, idempotencyKey?: string): Event {
    return {
      ...createTestEvent(
        TEST_CONSTANTS.AGGREGATE_ID,
        TEST_CONSTANTS.AGGREGATE_TYPE,
        tenantId,
        undefined,
        1000,
        undefined,
        {},
        id,
      ),
      idempotencyKey,
    };
  }

  beforeEach(() => {
    executor = new MapProjectionExecutor();
  });

  describe("given a delivery whose idempotency key is held by an EARLIER event", () => {
    it("skips the increment and appends nothing", async () => {
      const first = makeEvent("e-first", "tenant:eval-1:reported");
      const duplicate = makeEvent("e-dup", "tenant:eval-1:reported");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
        options: { dedupeByIdempotencyKey: true },
      });
      // The history loader applies first-occurrence dedup, so only the
      // FIRST holder of the key survives the read.
      mapDef.eventLoaderUpTo = vi.fn().mockResolvedValue([first]);

      const result = await executor.execute(mapDef, duplicate, context);

      expect(result).toBeNull();
      expect(store.append).not.toHaveBeenCalled();
    });
  });

  describe("given the delivery IS the first occurrence of its key", () => {
    it("maps and appends normally", async () => {
      const first = makeEvent("e-first", "tenant:eval-1:reported");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
        options: { dedupeByIdempotencyKey: true },
      });
      mapDef.eventLoaderUpTo = vi.fn().mockResolvedValue([first]);

      const result = await executor.execute(mapDef, first, context);

      expect(result).toEqual({ n: 1 });
      expect(store.append).toHaveBeenCalledWith({ n: 1 }, context);
    });
  });

  describe("given the history read cannot see the key holder (event-log read lag)", () => {
    it("fails open and maps the event — over-count beats undercount", async () => {
      const event = makeEvent("e-lagged", "tenant:eval-1:reported");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
        options: { dedupeByIdempotencyKey: true },
      });
      mapDef.eventLoaderUpTo = vi.fn().mockResolvedValue([]);

      const result = await executor.execute(mapDef, event, context);

      expect(result).toEqual({ n: 1 });
      expect(store.append).toHaveBeenCalled();
    });
  });

  describe("given the event carries no idempotency key", () => {
    it("maps without consulting the event log", async () => {
      const event = makeEvent("e-plain");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
        options: { dedupeByIdempotencyKey: true },
      });
      mapDef.eventLoaderUpTo = vi.fn();

      const result = await executor.execute(mapDef, event, context);

      expect(result).toEqual({ n: 1 });
      expect(mapDef.eventLoaderUpTo).not.toHaveBeenCalled();
    });
  });

  describe("given the event log answers who first held a key", () => {
    const at = (event: Event, createdAt: number): Event => ({ ...event, createdAt });

    function keyedProjection(holders: EventKeyHolder[]) {
      const store = createMockAppendStore<{ id: string }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: (event: Event) => ({ id: event.id }),
        options: { dedupeByIdempotencyKey: true },
      });
      const keyHolderLoader = vi.fn().mockResolvedValue(holders);
      mapDef.keyHolderLoader = keyHolderLoader;
      mapDef.eventLoaderUpTo = vi.fn();
      return { mapDef, keyHolderLoader };
    }
    const heldBy = (event: Event): EventKeyHolder => ({
      aggregateId: event.aggregateId,
      idempotencyKey: event.idempotencyKey ?? "",
      eventId: event.id,
      eventTimestamp: event.createdAt,
    });

    /** @scenario "A batch checks its redeliveries with one read of the log's keys" */
    it("asks once for a whole batch and skips only the later copies", async () => {
      const first = at(makeEvent("e-1", "key-1"), 1000);
      const copy = at(makeEvent("e-2", "key-1"), 2000);
      const other = at({ ...makeEvent("e-3", "key-1"), aggregateId: "aggregate-2" }, 3000);
      const plain = at(makeEvent("e-4"), 4000);
      const events = [first, copy, other, plain];
      const { mapDef, keyHolderLoader } = keyedProjection([heldBy(first), heldBy(other)]);

      const mapped = await executor.executeBatch(
        mapDef,
        events,
        events.map(({ aggregateId }) => ({ aggregateId, tenantId })),
      );

      expect(mapped.map(({ event }) => event.id)).toEqual(["e-1", "e-3", "e-4"]);
      expect(keyHolderLoader).toHaveBeenCalledTimes(1);
      expect(keyHolderLoader).toHaveBeenCalledWith({ tenantId, events: [first, copy, other] });
      expect(mapDef.eventLoaderUpTo).not.toHaveBeenCalled();
    });

    /** @scenario "A batch checks its redeliveries with one read of the log's keys" */
    it("maps an event whose key the log shows only on a later copy", async () => {
      const event = at(makeEvent("e-1", "key-1"), 1000);
      const { mapDef } = keyedProjection([heldBy(at(makeEvent("e-2", "key-1"), 2000))]);

      expect(await executor.execute(mapDef, event, context)).toEqual({ id: "e-1" });
    });

    it("orders two copies accepted in the same millisecond by id, as the log does", async () => {
      const event = at(makeEvent("e-2", "key-1"), 1000);

      const later = keyedProjection([heldBy(at(makeEvent("e-3", "key-1"), 1000))]);
      expect(await executor.execute(later.mapDef, event, context)).toEqual({ id: "e-2" });
      const earlier = keyedProjection([heldBy(at(makeEvent("e-1", "key-1"), 1000))]);
      expect(await executor.execute(earlier.mapDef, event, context)).toBeNull();
    });

    it("maps every event when the log shows none of the keys, and asks nothing without keys", async () => {
      const { mapDef, keyHolderLoader } = keyedProjection([]);

      expect(await executor.execute(mapDef, makeEvent("e-1", "key-1"), context)).not.toBeNull();
      expect(await executor.execute(mapDef, makeEvent("e-2"), context)).not.toBeNull();
      expect(keyHolderLoader).toHaveBeenCalledTimes(1);
    });

    it("fails the batch when the log cannot be read, so the queue retries it", async () => {
      const { mapDef, keyHolderLoader } = keyedProjection([]);
      keyHolderLoader.mockRejectedValue(
        Object.assign(new Error("event_log unavailable"), { code: "store_down" }),
      );

      await expect(
        executor.executeBatch(mapDef, [makeEvent("e-1", "key-1")], [context]),
      ).rejects.toMatchObject({ code: "store_down" });
    });
  });

  describe("given the option is not set", () => {
    it("never consults the event log even for keyed events", async () => {
      const event = makeEvent("e-keyed", "tenant:eval-1:reported");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
      });
      mapDef.eventLoaderUpTo = vi.fn();

      const result = await executor.execute(mapDef, event, context);

      expect(result).toEqual({ n: 1 });
      expect(mapDef.eventLoaderUpTo).not.toHaveBeenCalled();
    });
  });

  describe("given the history read fails", () => {
    it("propagates the error so the queue retries the delivery", async () => {
      const event = makeEvent("e-err", "tenant:eval-1:reported");
      const store = createMockAppendStore<{ n: number }>();
      const mapDef = createMockMapProjectionDefinition("rollup", {
        store,
        map: () => ({ n: 1 }),
        options: { dedupeByIdempotencyKey: true },
      });
      mapDef.eventLoaderUpTo = vi.fn().mockRejectedValue(new Error("event_log unavailable"));

      await expect(executor.execute(mapDef, event, context)).rejects.toThrow(
        "event_log unavailable",
      );
      expect(store.append).not.toHaveBeenCalled();
    });
  });
});
