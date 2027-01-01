import { describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import {
  createMockFoldProjectionDefinition,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import { FoldCacheWriteRefusedError } from "../../services/errorHandling.ts";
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
    expire: vi.fn(async (key: string, _seconds: number) => Number(entries.has(key))),
    pttl: vi.fn(async (_key: string) => 200_000),
  };
  const refuseNextCacheWrite = () => redis.set.mockRejectedValueOnce(new Error("OOM"));
  const fold = createMockFoldProjectionDefinition("tally", {
    store: new RedisCachedFoldStore<TallyState>(durable, redis as never, { keyPrefix: "tally" }),
    init: (): TallyState => ({ counted: [], UpdatedAt: 0, LastEventOccurredAt: 0 }),
    apply: (state: TallyState, event: Event): TallyState => ({
      counted: [...state.counted, event.id],
      UpdatedAt: event.createdAt,
      LastEventOccurredAt: event.occurredAt,
    }),
  });
  const log: Event[] = [];
  fold.eventLoader = async () => log;
  const executor = new FoldProjectionExecutor();
  const rebuild = async (missed: Event, deliveryAttempt: number) =>
    executor.rebuild(fold, missed, { aggregateId, tenantId, deliveryAttempt });
  /** Serves the whole log in one page, which an order-insensitive fold rebuilds from. */
  const readInPages = () => {
    fold.eventLoaderUpToPaged = async ({ after }) => (after === undefined ? log : []);
    fold.options = { ...fold.options, refoldOnOutOfOrder: false };
  };
  const deliver = async (events: Event[], deliveryAttempt?: number) =>
    (await executor.executeBatch(fold, events, {
      aggregateId,
      tenantId,
      ...(deliveryAttempt === undefined ? {} : { deliveryAttempt }),
    })) as TallyState;
  return { deliver, entries, log, readInPages, rebuild, redis, refuseNextCacheWrite, rows };
}

const [a, b, c, d] = ["a", "b", "c", "d"].map((id, index) => eventAt(id, (index + 1) * 1000)) as [
  Event,
  Event,
  Event,
  Event,
];

describe("given a batch folded on a cached state, whose own cache write Redis refuses", () => {
  /** @scenario a batch folded on a cached state runs again when its cache write is rejected */
  it("fails the job, and keeps the older entry for an hour", async () => {
    const { deliver, redis, refuseNextCacheWrite } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);
    refuseNextCacheWrite();

    await expect(deliver([b, c], 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);

    expect(redis.expire.mock.calls.map(([, seconds]) => seconds)).toEqual([3_600]);
  });

  /** @scenario a batch folded on a cached state runs again when its cache write is rejected */
  it("counts it once when it runs again, however often Redis refused it, and the next one too", async () => {
    const { deliver, refuseNextCacheWrite, rows } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);
    for (const attempt of [1, 2, 3]) {
      refuseNextCacheWrite();
      await expect(deliver([b, c], attempt)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);
    }

    await deliver([b, c], 4);
    await deliver([d], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c", "d"]);
  });

  /** @scenario a batch folded on a cached state runs again when its cache write is rejected */
  it("fails the job too when Redis refuses to keep the older entry longer", async () => {
    const { deliver, redis, refuseNextCacheWrite } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);
    refuseNextCacheWrite();
    redis.expire.mockRejectedValueOnce(new Error("READONLY"));

    await expect(deliver([b], 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);
  });

  /** @scenario a batch folded on a cached state runs again when its cache write is rejected */
  it("fails the job too when Redis does not say how long the older entry has left", async () => {
    const { deliver, redis, refuseNextCacheWrite } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);
    refuseNextCacheWrite();
    redis.expire.mockRejectedValueOnce(new Error("READONLY"));
    redis.pttl.mockRejectedValueOnce(new Error("LOADING"));

    await expect(deliver([b], 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);
  });

  /** @scenario an older entry that cannot be kept long enough is waited out */
  it("waits out an entry that would expire before the next run, and completes the job", async () => {
    const { deliver, entries, redis, refuseNextCacheWrite, rows } = createTallyFold({
      writesRow: () => true,
    });
    await deliver([a], 1);
    refuseNextCacheWrite();
    redis.expire.mockRejectedValueOnce(new Error("READONLY"));
    redis.pttl.mockImplementationOnce(async () => {
      setTimeout(() => entries.clear(), 5);
      return 10;
    });

    await deliver([b], 1);
    await deliver([c], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
  });

  /** @scenario a rejected fold cache write with no older entry completes the job */
  it("completes the job when the older entry has expired, and continues from the row", async () => {
    const { deliver, entries, redis, rows } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);
    redis.set.mockImplementationOnce(async () => {
      entries.clear();
      throw new Error("OOM");
    });

    await deliver([b], 1);
    await deliver([c], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
  });

  it("completes a fold run outside the queue, which nothing would run again", async () => {
    const { deliver, refuseNextCacheWrite, rows } = createTallyFold({ writesRow: () => true });
    await deliver([a]);
    refuseNextCacheWrite();

    await deliver([b]);

    expect(rows.at(-1)?.counted).toEqual(["a", "b"]);
  });
});

describe("given a missed event whose rebuild Redis refuses to cache", () => {
  /** @scenario a rebuild runs again when its cache write is rejected */
  it.each(["whole", "in pages"])(
    "runs the rebuild again and keeps the event, with the history read %s",
    async (reading) => {
      const fold = createTallyFold({ writesRow: () => true });
      if (reading === "in pages") fold.readInPages();
      await fold.deliver([a], 1);
      fold.log.push(a, b);
      fold.refuseNextCacheWrite();
      await expect(fold.rebuild(b, 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);

      await fold.rebuild(b, 2);
      await fold.deliver([c], 1);

      expect(fold.rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
    },
  );
});

describe("given a batch whose cache read failed and whose cache write is refused", () => {
  /** @scenario a batch runs again when both its cache read and its cache write are rejected */
  it("fails the job while the older entry is there, and counts each event once", async () => {
    const { deliver, redis, refuseNextCacheWrite, rows } = createTallyFold({
      writesRow: () => true,
    });
    await deliver([a], 1);
    redis.get.mockRejectedValueOnce(new Error("LOADING"));
    refuseNextCacheWrite();
    await expect(deliver([b], 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);

    await deliver([b], 2);
    await deliver([c], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
  });

  /** @scenario a batch whose cache read, write and expiry are all rejected completes */
  it("completes the job when Redis does not say whether an entry is there", async () => {
    const { deliver, redis, refuseNextCacheWrite, rows } = createTallyFold({
      writesRow: () => true,
    });
    await deliver([a], 1);
    redis.get.mockRejectedValueOnce(new Error("LOADING"));
    refuseNextCacheWrite();
    redis.expire.mockRejectedValueOnce(new Error("READONLY"));

    await deliver([b], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b"]);
  });

  /** @scenario a batch runs again when both its cache read and its cache write are rejected */
  it("completes the job when no entry is there", async () => {
    const { deliver, redis, refuseNextCacheWrite, rows } = createTallyFold({
      writesRow: () => true,
    });
    redis.get.mockRejectedValueOnce(new Error("LOADING"));
    refuseNextCacheWrite();

    await deliver([a], 1);

    expect(rows.at(-1)?.counted).toEqual(["a"]);
  });
});

describe("given a claim lost after one event of its batch was stored", () => {
  /** @scenario a batch partly applied by a lost claim is counted once, however often it runs again */
  it("counts each event once when the batch comes back as a first delivery and runs again", async () => {
    const { deliver, rows } = createTallyFold({ writesRow: () => true });
    await deliver([a], 1);

    await deliver([a, b], 1);
    await deliver([a, b, c], 2);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
  });
});

describe("given a batch folded on a state that did not come from the cache", () => {
  /** @scenario a rejected fold cache write with no older entry completes the job */
  it("completes the job when Redis refuses the cache write, and continues from the row", async () => {
    const { deliver, entries, refuseNextCacheWrite, rows } = createTallyFold({
      writesRow: () => true,
    });
    await deliver([a], 1);
    entries.clear();
    refuseNextCacheWrite();

    await deliver([b], 1);
    await deliver([c], 1);

    expect(rows.at(-1)?.counted).toEqual(["a", "b", "c"]);
  });
});

describe("given a state the durable store declines to write", () => {
  /** @scenario a rejected fold cache write keeps a state that only the cache holds */
  it("runs a batch whose cache write was refused again from the state the cache holds", async () => {
    const { deliver, refuseNextCacheWrite, rows } = createTallyFold({ writesRow: () => false });
    await deliver([a], 1);
    refuseNextCacheWrite();
    await expect(deliver([b], 1)).rejects.toBeInstanceOf(FoldCacheWriteRefusedError);

    const redelivered = await deliver([b], 2);

    expect(rows).toEqual([]);
    expect(redelivered.counted).toEqual(["a", "b"]);
  });
});
