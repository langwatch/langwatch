/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/own-event-store.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createTenantId } from "../../domain/tenantId.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";
import { wireFoldEventLoaders } from "../eventLogLoaders.ts";
import type { FoldProjectionDefinition } from "../foldProjection.types.ts";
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
async function foldedRun(store: UndeletableMemoryFoldStore<Notes>) {
  const log = EventStoreMemory.createForTesting<Noted>();
  const events = ["e1", "e2", "e3"].map((id, index) => noted({ id, at: index + 1 }));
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
  return { refold: () => executor.refoldRemaining(fold, context), erase };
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
