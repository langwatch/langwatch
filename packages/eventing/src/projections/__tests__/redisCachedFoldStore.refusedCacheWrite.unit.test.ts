import { describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import {
  createMockFoldProjectionDefinition,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import type { FoldProjectionStore } from "../foldProjection.types.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";
import { RedisCachedFoldStore } from "../redisCachedFoldStore.ts";

interface TallyState {
  counted: string[];
  UpdatedAt: number;
  LastEventOccurredAt: number;
}

const tenantId = createTestTenantId();
const aggregateId = TEST_CONSTANTS.AGGREGATE_ID;

const eventAt = (id: string, createdAt: number): Event =>
  createTestEvent(
    aggregateId,
    TEST_CONSTANTS.AGGREGATE_TYPE,
    tenantId,
    undefined,
    createdAt,
    undefined,
    {},
    id,
  );

/** A fold over a Redis double and a durable store that does not record the events it holds. */
function createTallyFold({ writesRow }: { writesRow: (state: TallyState) => boolean }) {
  const rows: TallyState[] = [];
  const durable: FoldProjectionStore<TallyState> = {
    get: async () => {
      const state = rows.at(-1);
      return state === undefined ? { kind: "empty" } : { kind: "folded", state };
    },
    store: async (state) => {
      if (writesRow(state)) rows.push(state);
    },
  };
  const entries = new Map<string, string>();
  const redis = {
    get: vi.fn(async (key: string) => entries.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      entries.set(key, value);
      return "OK";
    }),
    del: vi.fn(async (key: string) => Number(entries.delete(key))),
  };
  const fold = createMockFoldProjectionDefinition("tally", {
    store: new RedisCachedFoldStore<TallyState>(durable, redis as never, { keyPrefix: "tally" }),
    init: (): TallyState => ({ counted: [], UpdatedAt: 0, LastEventOccurredAt: 0 }),
    apply: (state: TallyState, event: Event): TallyState => ({
      counted: [...state.counted, event.id],
      UpdatedAt: event.createdAt,
      LastEventOccurredAt: event.occurredAt,
    }),
  });
  const executor = new FoldProjectionExecutor();
  const deliver = async (events: Event[], deliveryAttempt = 1) =>
    (await executor.executeBatch(fold, events, {
      aggregateId,
      tenantId,
      deliveryAttempt,
    })) as TallyState;
  return { deliver, redis, rows };
}

describe("RedisCachedFoldStore after a refused cache write", () => {
  describe("given a cached state and a batch stored whose cache write was refused", () => {
    describe("when the same batch is delivered again", () => {
      /** @scenario a batch delivered again after a rejected fold cache write is counted once */
      it("counts each event once", async () => {
        const { deliver, redis, rows } = createTallyFold({ writesRow: () => true });
        const batch = [eventAt("b", 2000), eventAt("c", 3000)];
        await deliver([eventAt("a", 1000)]);
        redis.set.mockRejectedValueOnce(new Error("OOM"));
        await deliver(batch);
        expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);

        const redelivered = await deliver(batch, 2);

        expect(redelivered.counted).toEqual(["a", "b", "c"]);
        expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
      });
    });
  });

  describe("given a state the durable store declines to write", () => {
    describe("when the cache write of a later state is refused", () => {
      /** @scenario a rejected fold cache write keeps a state that only the cache holds */
      it("folds the batch delivered again on the state the cache still holds", async () => {
        const { deliver, redis, rows } = createTallyFold({ writesRow: () => false });
        const later = [eventAt("b", 2000)];
        await deliver([eventAt("a", 1000)]);
        redis.set.mockRejectedValueOnce(new Error("OOM"));
        await deliver(later);

        const redelivered = await deliver(later, 2);

        expect(rows).toEqual([]);
        expect(redelivered.counted).toEqual(["a", "b"]);
      });
    });
  });
});
