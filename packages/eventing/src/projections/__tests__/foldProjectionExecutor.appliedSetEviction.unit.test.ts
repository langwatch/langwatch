import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import {
  createMockFoldProjectionDefinition,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import { MAX_APPLIED_EVENT_IDS } from "../foldCache/foldCacheEntry.ts";
import type { FoldProjectionStore } from "../foldProjection.types.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";
import type { ProjectionStoreContext } from "../projectionStoreContext.ts";

/** Tests applied-set eviction: commit records every recognized id, not just fresh ones. */
describe("FoldProjectionExecutor applied-set eviction", () => {
  const tenantId = createTestTenantId();

  interface FoldState {
    ids: string[];
    LastEventOccurredAt: number;
  }

  const init = (): FoldState => ({ ids: [], LastEventOccurredAt: 0 });

  function makeEvent(id: string, createdAt: number): Event {
    return createTestEvent(
      TEST_CONSTANTS.AGGREGATE_ID,
      TEST_CONSTANTS.AGGREGATE_TYPE,
      tenantId,
      undefined,
      createdAt,
      undefined,
      {},
      id,
    );
  }

  function durableStore({
    state,
    appliedEventIds,
  }: {
    state: FoldState | null;
    appliedEventIds: string[];
  }): {
    store: FoldProjectionStore<FoldState>;
    storeFn: ReturnType<typeof vi.fn>;
  } {
    const storeFn = vi.fn().mockResolvedValue(undefined);
    const store: FoldProjectionStore<FoldState> = {
      get: vi.fn().mockResolvedValue({ kind: "folded", state: state }),
      getWithApplied: vi.fn().mockResolvedValue({ state, appliedEventIds }),
      store: storeFn,
    };
    return { store, storeFn };
  }

  const appendingApply = () =>
    vi.fn((state: FoldState, event: Event): FoldState => ({
      ids: [...state.ids, event.id],
      LastEventOccurredAt: Math.max(state.LastEventOccurredAt, event.occurredAt ?? 0),
    }));

  const committedAppliedIds = (storeFn: ReturnType<typeof vi.fn>): string[] =>
    ((storeFn.mock.calls[0]?.[1] as ProjectionStoreContext | undefined)?.appliedEventIds ??
      []) as string[];

  let executor: FoldProjectionExecutor;

  beforeEach(() => {
    executor = new FoldProjectionExecutor();
  });

  describe("given a batch carrying one already-applied event and three new ones", () => {
    describe("when it commits on a first attempt", () => {
      /** @scenario 'A commit records every id it recognised' */
      it("keeps the already-applied id in the set instead of evicting it", async () => {
        const events = ["c0", "c1", "c2", "c3"].map((id, index) => makeEvent(id, 1000 + index));
        const { store, storeFn } = durableStore({
          state: { ids: ["c0"], LastEventOccurredAt: 1000 },
          appliedEventIds: ["c0"],
        });
        const fold = createMockFoldProjectionDefinition("eviction", {
          store,
          init,
          apply: appendingApply(),
        });

        await executor.executeBatch(fold, events, {
          aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
          tenantId,
        });

        // c0 was correctly not re-folded — but the state it is folded into is
        // the one being committed, so the set must still vouch for it. Drop it
        // and the next delivery carrying c0 folds it twice.
        expect([...committedAppliedIds(storeFn)].toSorted()).toEqual(["c0", "c1", "c2", "c3"]);
      });
    });
  });

  describe("given a single already-applied event redelivered alongside nothing", () => {
    describe("when the batch is entirely redelivery", () => {
      it("does not store at all, so nothing can be evicted", async () => {
        const events = ["c0", "c1"].map((id, index) => makeEvent(id, 1000 + index));
        const { store, storeFn } = durableStore({
          state: { ids: ["c0", "c1"], LastEventOccurredAt: 1001 },
          appliedEventIds: ["c0", "c1"],
        });
        const fold = createMockFoldProjectionDefinition("eviction-noop", {
          store,
          init,
          apply: appendingApply(),
        });

        await executor.executeBatch(fold, events, {
          aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
          tenantId,
        });

        expect(storeFn).not.toHaveBeenCalled();
      });
    });
  });

  describe("given two events sent under one idempotency key", () => {
    const first = { ...makeEvent("first", 1000), idempotencyKey: "one-key" };
    const second = { ...makeEvent("second", 1001), idempotencyKey: "one-key" };
    const folded = async (input: {
      options: { lastCopyWins?: boolean };
      events: Event[];
      isFirstApplied?: boolean;
    }): Promise<string[]> => {
      const { store } = durableStore({
        state: input.isFirstApplied ? { ids: ["first"], LastEventOccurredAt: 1000 } : null,
        appliedEventIds: input.isFirstApplied ? ["one-key"] : [],
      });
      const fold = createMockFoldProjectionDefinition("copies", {
        store,
        init,
        apply: appendingApply(),
        options: input.options,
      });
      const state = await executor.executeBatch(fold, input.events, {
        aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
        tenantId,
      });
      return state.ids;
    };

    /** @scenario "a fold whose last copy wins folds the newest copy sent under one key" */
    it("folds the newest copy last where the last copy wins, and only the first elsewhere", async () => {
      const events = [second, first];

      expect(await folded({ options: { lastCopyWins: true }, events })).toEqual([
        "first",
        "second",
      ]);
      expect(await folded({ options: {}, events })).toEqual(["first"]);
    });

    /** @scenario "a fold whose last copy wins folds the newest copy sent under one key" */
    it("folds a later copy on its own only where the last copy wins", async () => {
      const later = { events: [second], isFirstApplied: true };

      expect(await folded({ options: { lastCopyWins: true }, ...later })).toEqual([
        "first",
        "second",
      ]);
      expect(await folded({ options: {}, ...later })).toEqual(["first"]);
    });
  });

  describe("given more events than the set holds, the first of them sent again last", () => {
    const events: Event[] = [
      ...Array.from({ length: MAX_APPLIED_EVENT_IDS + 1 }, (_, i) => makeEvent(`e${i}`, 1000 + i)),
      { ...makeEvent("e0-again", 9000), idempotencyKey: "e0" },
    ];
    const newest = [...events.slice(2, -1).map(({ id }) => id), "e0"];

    describe.each([
      { delivery: "fresh", deliveryAttempt: 1 },
      { delivery: "retried", deliveryAttempt: 2 },
    ])("when a $delivery delivery commits", ({ deliveryAttempt }) => {
      /** @scenario "an event applied again is remembered by its latest delivery" */
      it("remembers the event sent again and forgets the oldest", async () => {
        const { store, storeFn } = durableStore({ state: init(), appliedEventIds: [] });
        const fold = createMockFoldProjectionDefinition("eviction-again", {
          store,
          init,
          apply: appendingApply(),
          options: { lastCopyWins: true },
        });

        await executor.executeBatch(fold, events, {
          aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
          tenantId,
          deliveryAttempt,
        });

        expect(committedAppliedIds(storeFn)).toEqual(newest);
      });
    });
  });

  describe("given a fresh delivery with nothing previously applied", () => {
    describe("when it commits", () => {
      it("records exactly the delivered ids, keeping the set bounded", async () => {
        const events = ["a", "b"].map((id, index) => makeEvent(id, 1000 + index));
        const { store, storeFn } = durableStore({
          state: null,
          appliedEventIds: [],
        });
        const fold = createMockFoldProjectionDefinition("eviction-fresh", {
          store,
          init,
          apply: appendingApply(),
        });

        await executor.executeBatch(fold, events, {
          aggregateId: TEST_CONSTANTS.AGGREGATE_ID,
          tenantId,
        });

        // The replace-on-fresh-delivery garbage collection still holds: the
        // set is this delivery's ids, not an ever-growing history.
        expect([...committedAppliedIds(storeFn)].toSorted()).toEqual(["a", "b"]);
      });
    });
  });
});
