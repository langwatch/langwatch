/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createTenantId } from "../../domain/tenantId.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";
import { wireFoldEventLoaders } from "../eventLogLoaders.ts";
import type { FoldProjectionDefinition, FoldProjectionOptions } from "../foldProjection.types.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";
import { MemoryFoldStore, UndeletableMemoryFoldStore } from "./memoryFoldStore.fixture.ts";

const NOTED = "lw.test.noted";
const notedSchema = testEventSchema(NOTED, z.object({ note: z.string() }));
type Noted = z.infer<typeof notedSchema>;
interface Notes {
  notes: string[];
  lastEventOccurredAt: number;
}

const tenantId = createTenantId("project-1");
const context = { aggregateId: "run-1", tenantId };

function noted({ id, at }: { id: string; at: number }): Noted {
  return {
    id,
    aggregateId: "run-1",
    aggregateType: "run",
    tenantId,
    type: NOTED,
    version: "2026-12-02",
    createdAt: at,
    occurredAt: at,
    data: { note: `note of ${id}` },
  };
}

/** A fold over a memory event log, its row folded from `e1`, `e2` and `e3`. */
async function foldedRun(
  store: UndeletableMemoryFoldStore<Notes>,
  {
    events = ["e1", "e2", "e3"].map((id, index) => noted({ id, at: index + 1 })),
    options = {},
  }: { events?: Noted[]; options?: FoldProjectionOptions } = {},
) {
  const log = EventStoreMemory.createForTesting<Noted>();
  await log.storeEvents(events, { tenantId }, "run");
  const fold: FoldProjectionDefinition<Notes, Noted> = {
    name: "noter",
    version: "2026-12-02",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [NOTED],
    init: () => ({ notes: [], lastEventOccurredAt: 0 }),
    apply: (state, event) => ({
      notes: [...state.notes, event.data.note],
      lastEventOccurredAt: event.occurredAt,
    }),
    store,
    options,
  };
  wireFoldEventLoaders({ fold, log: { aggregateType: "run", eventStore: log } });
  const executor = new FoldProjectionExecutor();
  for (const event of events) await executor.execute(fold, event, context);
  const erase = (eventIds: string[]) =>
    log.eraseAggregates({
      tenantId: "project-1",
      aggregateType: "run",
      aggregateIds: ["run-1"],
      eventIds,
    });
  return {
    log,
    foldLate: async (event: Noted) => {
      await log.storeEvents([event], { tenantId }, "run");
      await executor.execute(fold, event, context);
    },
    refold: () => executor.refoldRemaining(fold, { ...context, erasureId: "erasure-1" }),
    refoldAfterMiss: () =>
      executor.execute(
        {
          ...fold,
          options: { ...options, refoldOnStoreMiss: true },
          store: new MemoryFoldStore<Notes>(),
        },
        events.at(-1)!,
        context,
      ),
    rebuild: () => executor.rebuildBatch(fold, { missed: [events[0]!] }, context),
    erase,
  };
}

describe("FoldProjectionExecutor.refoldRemaining", () => {
  describe("given events left after an erase", () => {
    it("leaves one row version, folded from init, holding only the remaining events", async () => {
      const store = new MemoryFoldStore<Notes>();
      const { refold, erase } = await foldedRun(store);
      expect(store.versionsOf(context).at(-1)?.state.notes).toEqual([
        "note of e1",
        "note of e2",
        "note of e3",
      ]);
      await erase(["e2"]);

      expect(await refold()).toEqual({ refolded: 2 });

      expect(store.versionsOf(context)).toEqual([
        {
          state: { notes: ["note of e1", "note of e3"], lastEventOccurredAt: 3 },
          appliedEventIds: ["e1", "e3"],
        },
      ]);
    });
  });

  describe("given two events under one idempotency key in the log", () => {
    const events = ["first", "second"].map((id, index) => ({
      ...noted({ id, at: index + 1 }),
      idempotencyKey: "one-key",
    }));

    /** @scenario "a rebuild folds the same copies as the live fold did" */
    it.each([
      {
        folds: "both where the last copy wins",
        options: { eventOrdering: "acceptedAt", lastCopyWins: true } as const,
        notes: ["note of first", "note of second"],
      },
      { folds: "the first elsewhere", options: {}, notes: ["note of first"] },
    ])("folds $folds", async ({ options, notes }) => {
      const store = new MemoryFoldStore<Notes>();
      const { refold, rebuild, refoldAfterMiss } = await foldedRun(store, { events, options });
      const live = store.versionsOf(context).at(-1)?.state;
      expect(live?.notes).toEqual(notes);

      expect(await rebuild()).toEqual(live);
      expect(await refoldAfterMiss()).toEqual(live);
      await refold();
      expect(store.versionsOf(context)).toEqual([{ state: live, appliedEventIds: ["one-key"] }]);
    });
  });

  describe("given a fold that also refolds for a late event", () => {
    /** @scenario "Only a rebuild after an erase asks for a history without the deleted events" */
    it("asks the log to leave out what an unfinished delete names only after an erase", async () => {
      const { log, refold, foldLate } = await foldedRun(new MemoryFoldStore<Notes>());
      const reads = vi.spyOn(log, "getEvents");
      const asked = () => reads.mock.calls.map(([request]) => request.shouldApplyDeletes === true);

      await foldLate(noted({ id: "late", at: 1 }));
      expect(asked()).toEqual([false]);

      await refold();
      expect(asked()).toEqual([false, true]);
    });
  });

  describe("given no events left", () => {
    it("deletes the folded state", async () => {
      const store = new MemoryFoldStore<Notes>();
      const { refold, erase } = await foldedRun(store);
      await erase(["e1", "e2", "e3"]);

      expect(await refold()).toEqual({ refolded: 0 });

      expect(store.versionsOf(context)).toEqual([]);
    });

    /** @scenario "A rebuild with no events left over a store that cannot delete is refused by name" */
    it("refuses by name when the store cannot delete, writing nothing", async () => {
      const store = new UndeletableMemoryFoldStore<Notes>();
      const { refold, erase } = await foldedRun(store);
      const before = store.versionsOf(context);
      await erase(["e1", "e2", "e3"]);

      await expect(refold()).rejects.toMatchObject({
        name: "ConfigurationError",
        message: /noter/,
      });

      expect(store.versionsOf(context)).toEqual(before);
    });
  });
});
