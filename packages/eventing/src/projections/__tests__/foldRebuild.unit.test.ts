/**
 * @vitest-environment node
 * A missed hand-off rebuilds its fold's aggregate as a job in the aggregate's
 * own lane. See specs/durable-handoff.feature.
 */
import { describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import type { EventSourcedQueueProcessor } from "../../queues/index.ts";
import {
  createMockFoldProjectionDefinition,
  createMockFoldProjectionStore,
  createTestEvent,
  createTestTenantId,
  parseTestEvent,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import { type JobRegistryEntry, QueueManager } from "../../services/queues/queueManager.ts";
import {
  compareEventLogPageOrder,
  compareEventLogPagePositions,
  type EventLogPageCursor,
  eventLogPagePositionOf,
} from "../../stores/event-log-page-order.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";
import { EventRepositoryMemory } from "../../stores/repositories/eventRepositoryMemory.ts";
import { wireFoldEventLoaders } from "../eventLogLoaders.ts";
import { MAX_APPLIED_EVENT_IDS } from "../foldCache/foldCacheEntry.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";
import type { ProjectionStoreContext } from "../projectionStoreContext.ts";

interface Count {
  count: number;
  seen: string[];
  LastEventOccurredAt: number;
}

const tenantId = createTestTenantId();
const aggregateType = TEST_CONSTANTS.AGGREGATE_TYPE;
const aggregateId = TEST_CONSTANTS.AGGREGATE_ID;
const at = (createdAt: number) =>
  createTestEvent(aggregateId, aggregateType, tenantId, TEST_CONSTANTS.EVENT_TYPE_1, createdAt);
const context: ProjectionStoreContext = { aggregateId, tenantId };

/** A counting fold over a store that keeps one row and its applied-id set. */
function countingFold({ log }: { log: () => Event[] }) {
  let row: { state: Count; applied: string[] } | null = null;
  const store = createMockFoldProjectionStore<Count>();
  store.getWithApplied = async () =>
    row
      ? { state: row.state, appliedEventIds: row.applied }
      : { state: null, appliedEventIds: [], miss: "absent" };
  vi.mocked(store.store).mockImplementation(async (state, storeContext) => {
    row = { state, applied: [...(storeContext.appliedEventIds ?? [])] };
  });
  const fold = createMockFoldProjectionDefinition("counter", {
    store,
    init: (): Count => ({ count: 0, seen: [], LastEventOccurredAt: 0 }),
    apply: (state: Count, event: Event): Count => ({
      count: state.count + 1,
      seen: [...state.seen, event.id],
      LastEventOccurredAt: Math.max(state.LastEventOccurredAt, event.occurredAt),
    }),
  });
  fold.eventLoader = async () => log();
  return { fold, current: () => row };
}

describe("rebuilding a fold's aggregate for a missed hand-off", () => {
  const executor = new FoldProjectionExecutor();

  describe("given a live event appended after the rebuild read the log", () => {
    /** @scenario "A live event arriving during the rebuild is not lost" */
    it("folds the live event on top when its job runs after the rebuild", async () => {
      const [first, missed, live] = [at(1_000), at(2_000), at(3_000)];
      const log = [first, missed];
      const { fold, current } = countingFold({ log: () => log });
      await executor.execute(fold, first, context);

      await executor.rebuild(fold, missed, context);
      log.push(live);
      await executor.execute(fold, live, context);

      expect(current()?.state.seen).toEqual([first.id, missed.id, live.id]);
    });
  });

  describe("given a live event the rebuild already read, still queued behind it", () => {
    /** @scenario "A live event arriving during the rebuild is not lost" */
    it("skips the live job, so the event is folded exactly once", async () => {
      const [first, missed, live] = [at(1_000), at(2_000), at(3_000)];
      const { fold, current } = countingFold({ log: () => [first, missed, live] });
      await executor.execute(fold, first, context);

      await executor.rebuild(fold, missed, context);
      await executor.execute(fold, live, context);

      expect(current()?.state.seen).toEqual([first.id, missed.id, live.id]);
    });
  });

  describe("given the missed event redelivers a key the fold already applied under another id", () => {
    const keyed = (createdAt: number, id: string) => ({
      ...at(createdAt),
      id,
      idempotencyKey: "span-key",
    });

    describe("when the first history read lags behind the log", () => {
      /** @scenario "A rebuild for a redelivered key folds the event log's copy, not the redelivery" */
      it("retries until the log returns its copy and folds that copy, not the redelivery", async () => {
        const original = keyed(1_000, "evt-original");
        const redelivery = keyed(2_000, "evt-redelivery");
        const reads = [[], [original]];
        let read = 0;
        const { fold, current } = countingFold({
          log: () => reads[Math.min(read++, reads.length - 1)]!,
        });
        const retrying = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [0] });
        await retrying.execute(fold, original, context);

        await retrying.rebuild(fold, redelivery, context);

        expect(read).toBeGreaterThan(1);
        expect(current()?.state.seen).toEqual([original.id]);
      });
    });

    describe("when the log never returns an event under the key", () => {
      /** @scenario "A rebuild for a redelivered key folds the event log's copy, not the redelivery" */
      it("refuses the incomplete history and leaves the job to retry", async () => {
        const original = keyed(1_000, "evt-original");
        const redelivery = keyed(2_000, "evt-redelivery");
        const { fold, current } = countingFold({ log: () => [] });
        const strict = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [] });
        await strict.execute(fold, original, context);

        await expect(strict.rebuild(fold, redelivery, context)).rejects.toThrow(
          "read an incomplete history; retrying",
        );
        expect(current()?.state.seen).toEqual([original.id]);
      });
    });
  });

  describe("given a fold that does not depend on event order and reads its history in pages", () => {
    /**
     * A paged reader that serves the log like the real store: page order, the
     * strict `after` cursor, the `limit`, and the `upToEvent` bound.
     */
    function pagedReader({ log }: { log: () => Event[] }) {
      return vi.fn(
        async (ctx: {
          upToEvent: Event;
          after: EventLogPageCursor | undefined;
          limit: number;
        }): Promise<Event[]> => {
          const { after } = ctx;
          return log()
            .filter(
              (e) =>
                e.createdAt < ctx.upToEvent.createdAt ||
                (e.createdAt === ctx.upToEvent.createdAt && e.id <= ctx.upToEvent.id),
            )
            .toSorted(compareEventLogPageOrder)
            .filter(
              (e) => !after || compareEventLogPagePositions(eventLogPagePositionOf(e), after) > 0,
            )
            .slice(0, ctx.limit);
        },
      );
    }

    function pagedCountingFold({ log }: { log: () => Event[] }) {
      const counting = countingFold({ log });
      const wholeHistory = vi.fn(async () => log());
      counting.fold.eventLoader = wholeHistory;
      const paged = pagedReader({ log });
      counting.fold.eventLoaderUpToPaged = paged;
      counting.fold.options = { ...counting.fold.options, refoldOnOutOfOrder: false };
      return { ...counting, wholeHistory, paged };
    }

    describe("when the aggregate's history spans many pages, with events after the missed one", () => {
      /** @scenario "A fold that does not depend on event order rebuilds a page at a time" */
      it("reads the history a page at a time and ends equal to a full replay", async () => {
        const log = Array.from({ length: 7 }, (_, i) => at(1_000 * (i + 1)));
        const missed = log[3]!;
        const { fold, current, wholeHistory, paged } = pagedCountingFold({ log: () => log });
        const pagesOfTwo = new FoldProjectionExecutor({ refoldPageSize: 2 });
        await pagesOfTwo.execute(fold, log[0]!, context);

        await pagesOfTwo.rebuild(fold, missed, context);

        expect(wholeHistory).not.toHaveBeenCalled();
        expect(paged.mock.calls.length).toBeGreaterThan(1);
        for (const [request] of paged.mock.calls) expect(request.limit).toBe(2);
        expect(current()?.state.seen).toEqual(log.map((e) => e.id));
      });

      /** @scenario "A fold that does not depend on event order rebuilds a page at a time" */
      it("stores only the newest applied ids once the history outgrows the applied set", async () => {
        const log = Array.from({ length: 2 * MAX_APPLIED_EVENT_IDS + 1 }, (_, i) => at(i + 1));
        const { fold, current } = pagedCountingFold({ log: () => log });
        await executor.execute(fold, log[0]!, context);

        await executor.rebuild(fold, log[1]!, context);

        expect(current()?.state.count).toBe(log.length);
        expect(current()?.applied).toEqual(log.slice(-MAX_APPLIED_EVENT_IDS).map((e) => e.id));
      });

      /** @scenario "A paged history read seeks through the event log's sort key" */
      it("keeps the newest applied ids by arrival when the pages come in key order", async () => {
        // Keys run against arrival, so the last page read holds the OLDEST events.
        const log = Array.from({ length: 2 * MAX_APPLIED_EVENT_IDS + 1 }, (_, i) => ({
          ...at(i + 1),
          idempotencyKey: `key-${String(1_000_000 - i).padStart(7, "0")}`,
        }));
        const { fold, current } = pagedCountingFold({ log: () => log });
        await executor.execute(fold, log[0]!, context);

        await executor.rebuild(fold, log[1]!, context);

        expect(current()?.state.count).toBe(log.length);
        expect(current()?.applied).toEqual(
          log.slice(-MAX_APPLIED_EVENT_IDS).map((e) => e.idempotencyKey),
        );
      });

      /** @scenario "A live event arriving during the rebuild is not lost" */
      it("skips a queued live job the rebuild already read", async () => {
        const log = Array.from({ length: 5 }, (_, i) => at(1_000 * (i + 1)));
        const live = log[4]!;
        const { fold, current } = pagedCountingFold({ log: () => log });
        const pagesOfTwo = new FoldProjectionExecutor({ refoldPageSize: 2 });
        await pagesOfTwo.execute(fold, log[0]!, context);

        await pagesOfTwo.rebuild(fold, log[2]!, context);
        await pagesOfTwo.execute(fold, live, context);

        expect(current()?.state.seen).toEqual(log.map((e) => e.id));
      });
    });

    describe("when the fold already applied an event the first read does not return", () => {
      /** @scenario "A paged rebuild retries a history that lags behind what the fold applied" */
      it("re-reads from the first page and ends equal to a full replay, folding nothing twice", async () => {
        const log = Array.from({ length: 5 }, (_, i) => at(1_000 * (i + 1)));
        const [applied, missed] = [log[0]!, log[2]!];
        let lagging = true;
        const { fold, current, paged } = pagedCountingFold({
          log: () => (lagging ? log.slice(1) : log),
        });
        const retrying = new FoldProjectionExecutor({
          refoldPageSize: 2,
          refoldHistoryRetryDelaysMs: [0, 0],
        });
        await retrying.execute(fold, applied, context);
        paged.mockClear();
        paged.mockImplementationOnce(async (request) => {
          const page = await pagedReader({ log: () => log.slice(1) })(request);
          lagging = false;
          return page;
        });

        await retrying.rebuild(fold, missed, context);

        const passStarts = paged.mock.calls.filter(([request]) => request.after === undefined);
        expect(passStarts).toHaveLength(2);
        expect(current()?.state.seen).toEqual(log.map((e) => e.id));
      });
    });

    describe("when the missed event redelivers a key the fold applied and the first read lags", () => {
      const keyed = (createdAt: number, id: string) => ({
        ...at(createdAt),
        id,
        idempotencyKey: "span-key",
      });

      /** @scenario "A rebuild for a redelivered key folds the event log's copy, not the redelivery" */
      it("retries until the log returns its copy and folds that copy, not the redelivery", async () => {
        const original = keyed(1_000, "evt-original");
        const redelivery = keyed(2_000, "evt-redelivery");
        const reads: Event[][] = [[], [original]];
        let read = 0;
        const { fold, current, paged } = pagedCountingFold({ log: () => [original] });
        const retrying = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [0] });
        await retrying.execute(fold, original, context);
        paged.mockClear();
        paged.mockImplementation(async (request) =>
          pagedReader({ log: () => reads[Math.min(read++, reads.length - 1)]! })(request),
        );

        await retrying.rebuild(fold, redelivery, context);

        expect(read).toBeGreaterThan(1);
        expect(current()?.state.seen).toEqual([original.id]);
      });
    });

    describe("when the fold already applied an event the log never returns", () => {
      /** @scenario "A paged rebuild retries a history that lags behind what the fold applied" */
      it("refuses the incomplete history and leaves the job to retry", async () => {
        const [applied, missed] = [at(1_000), at(2_000)];
        const log: Event[] = [applied];
        const { fold, current } = pagedCountingFold({ log: () => log });
        const strict = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [] });
        await strict.execute(fold, applied, context);
        log.length = 0;

        await expect(strict.rebuild(fold, missed, context)).rejects.toThrow(
          "read an incomplete history; retrying",
        );
        expect(current()?.state.seen).toEqual([applied.id]);
      });
    });
  });

  describe("given an aggregate that started long before the event its fold missed", () => {
    const [first, missed] = [at(1_000), at(9_000)];
    const log = [first, missed];

    /** Notes where each read of the history starts. */
    function notingFold({ isPaged }: { isPaged: boolean }) {
      const counting = countingFold({ log: () => log });
      const starts = new Set<number | undefined>();
      counting.fold.eventLoader = async ({ occurredAtMs }) => {
        starts.add(occurredAtMs);
        return log;
      };
      if (isPaged) {
        counting.fold.options = { ...counting.fold.options, refoldOnOutOfOrder: false };
        counting.fold.eventLoaderUpToPaged = async ({ upToEvent }) => {
          starts.add(upToEvent.occurredAt);
          return log;
        };
      }
      return { ...counting, starts };
    }

    describe.each([{ isPaged: false }, { isPaged: true }])("when paged is $isPaged", (shape) => {
      /** @scenario "A rebuild for old events reads the log from the aggregate's first event" */
      it("reads from the first event on, and finds the state filed under the last", async () => {
        const { fold, starts } = notingFold(shape);
        const windows: ProjectionStoreContext["readWindow"][] = [];
        fold.options = { ...fold.options, trustAbsentMiss: true, readWindow: { widthMs: 100 } };
        fold.store.getWithApplied = async (_key, { readWindow }) => {
          windows.push(readWindow);
          return { state: null, appliedEventIds: [], miss: "absent" };
        };
        const span = { firstAtMs: first.occurredAt, lastAtMs: 20_000 };

        await executor.rebuildBatch(fold, { missed: [missed], span }, context);

        expect([...starts]).toEqual([first.occurredAt]);
        // A row filed under a time no event occurred at is found by the read with no window.
        expect(windows).toEqual([{ fromMs: first.occurredAt - 100, toMs: 20_100 }, undefined]);
      });

      /** @scenario "A rebuild for a missed hand-off reads the log from the event it missed" */
      it("reads from the missed event on, and asks the log for no more than its history", async () => {
        const { fold, starts } = notingFold(shape);
        const eventStore = EventStoreMemory.createForTesting(
          EventRepositoryMemory.createForTesting(),
        );
        const keysRead = vi.spyOn(eventStore, "findEventKeysOfAggregates");
        wireFoldEventLoaders({ fold, log: { aggregateType, eventStore } });

        await executor.rebuild(fold, missed, context);

        expect([...starts]).toEqual([missed.occurredAt]);
        expect(keysRead).not.toHaveBeenCalled();
      });

      /** @scenario "A rebuild leaves the stored row where it is filed" */
      it("keeps the named fields of the stored state and folds the rest again", async () => {
        const { fold, current } = notingFold(shape);
        const { apply } = fold;
        fold.apply = (state, event) => ({ ...state, ...apply(state, event) });
        fold.options = { ...fold.options, keptOnRebuild: () => ({ filedAt: 7 }) };
        await executor.execute(fold, first, context);

        await executor.rebuild(fold, missed, context);

        expect(current()?.state).toMatchObject({ filedAt: 7, seen: [first.id, missed.id] });
      });
    });
  });

  describe("given a fold that missed several events of one aggregate", () => {
    const log = Array.from({ length: 9 }, (_, i) => ({
      ...at(1_000 * (i + 1)),
      idempotencyKey: `key-${i}`,
    }));
    const missed = [log[6]!, log[2]!, log[4]!];

    /** Reads the log in order, or in pages for a fold that does not depend on event order. */
    function foldOver({ history, isPaged }: { history: () => Event[]; isPaged: boolean }) {
      const counting = countingFold({ log: history });
      if (isPaged) {
        counting.fold.eventLoaderUpToPaged = async () => history();
        counting.fold.options = { ...counting.fold.options, refoldOnOutOfOrder: false };
      }
      return counting;
    }

    describe.each([
      { isPaged: false, shape: "a fold that follows event order" },
      { isPaged: true, shape: "a fold that reads its history in pages" },
    ])("given $shape", ({ isPaged }) => {
      describe.each([
        { shown: "every missed event", history: log },
        { shown: "none of them yet", history: log.filter((event) => !missed.includes(event)) },
      ])("when the history read returns $shown", ({ history }) => {
        /** @scenario "Rebuilding for several missed events ends as rebuilding for each in turn" */
        it("ends with the state and applied set of one rebuild per event", async () => {
          const once = foldOver({ history: () => history, isPaged });
          await executor.execute(once.fold, log[0]!, context);
          await executor.rebuildBatch(once.fold, { missed }, context);

          let landed = history;
          const inTurn = foldOver({ history: () => landed, isPaged });
          await executor.execute(inTurn.fold, log[0]!, context);
          for (const event of missed) {
            await executor.rebuild(inTurn.fold, event, context);
            // The log shows an event by the time the next one is rebuilt.
            landed = log.filter((e) => landed.includes(e) || e === event);
          }

          expect(once.current()?.state.count).toBe(log.length);
          expect(once.current()?.state.seen.toSorted()).toEqual(
            inTurn.current()?.state.seen.toSorted(),
          );
          expect(once.current()?.applied.toSorted()).toEqual(inTurn.current()?.applied.toSorted());
        });
      });

      /** @scenario "A missed event cannot hide a history that lags behind the fold's state" */
      it("refuses a history behind the stored state, though a later missed event passes it", async () => {
        const [before, folded, after] = [log[1]!, log[3]!, log[5]!];
        const { fold, current } = foldOver({ history: () => [], isPaged });
        // A store that keeps no applied set leaves only the occurred-at frontier to go by.
        const readApplied = fold.store.getWithApplied!;
        fold.store.getWithApplied = async (...args) => ({
          ...(await readApplied(...args)),
          appliedEventIds: [],
        });
        const strict = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [] });
        await strict.execute(fold, folded, context);

        await expect(
          strict.rebuildBatch(fold, { missed: [after, before] }, context),
        ).rejects.toThrow("read an incomplete history; retrying");
        expect(current()?.state.seen).toEqual([folded.id]);
      });
    });
  });

  describe("given the fold's queued lanes", () => {
    /** @scenario "The rebuild job runs in the aggregate's own ordered lane" */
    it("routes the rebuild job to the same group as the aggregate's live fold jobs", () => {
      const globalQueue: EventSourcedQueueProcessor<Record<string, unknown>> = {
        send: vi.fn().mockResolvedValue(undefined),
        sendBatch: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        waitUntilReady: vi.fn().mockResolvedValue(undefined),
      };
      const globalJobRegistry = new Map<string, JobRegistryEntry>();
      const manager = new QueueManager({
        parseEvent: parseTestEvent,
        aggregateType,
        pipelineName: "test-pipeline",
        globalQueue,
        globalJobRegistry,
      });
      manager.initializeProjectionQueues({
        projections: { counter: { name: "counter" } },
        onEvent: vi.fn(),
        onRebuild: vi.fn(),
      });
      const event = at(1_000);

      const live = globalJobRegistry.get("test-pipeline:projection:counter")?.route(event);
      const rebuild = globalJobRegistry
        .get("test-pipeline:projectionRebuild:counter")
        ?.route(event);

      expect(rebuild?.groupKey).toBe(`${tenantId}/fold/counter/${aggregateType}:${aggregateId}`);
      expect(rebuild?.groupKey).toBe(live?.groupKey);
    });

    /** @scenario "A fold that takes one event at a time rebuilds one missed event at a time" */
    it("coalesces rebuild jobs up to the lane's own cap, and never for a lane that opted out", () => {
      const globalJobRegistry = new Map<string, JobRegistryEntry>();
      const manager = new QueueManager({
        parseEvent: parseTestEvent,
        aggregateType,
        pipelineName: "test-pipeline",
        globalQueue: {
          send: vi.fn(),
          sendBatch: vi.fn(),
          close: vi.fn(),
          waitUntilReady: vi.fn(),
        },
        globalJobRegistry,
      });
      manager.initializeProjectionQueues({
        projections: {
          counter: { name: "counter", coalesceMaxBatch: 50 },
          oneByOne: { name: "oneByOne", coalesceMaxBatch: 1 },
        },
        onEvent: vi.fn(),
        onRebuild: vi.fn(),
        onRebuildBatch: vi.fn(),
      });
      const entryOf = (name: string) =>
        globalJobRegistry.get(`test-pipeline:projectionRebuild:${name}`);

      expect(entryOf("counter")?.route(at(1_000)).coalesceMaxBatch).toBe(50);
      expect(entryOf("counter")?.readBatch).toBeDefined();
      expect(entryOf("oneByOne")?.route(at(1_000)).coalesceMaxBatch).toBe(1);
      expect(entryOf("oneByOne")?.readBatch).toBeUndefined();
    });
  });
});
