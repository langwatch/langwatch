/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createTenantId } from "../../domain/tenantId.ts";
import { testEventSchema } from "../../services/__tests__/testHelpers.ts";
import { EventStoreMemory } from "../../stores/eventStoreMemory.ts";
import { wireFoldEventLoaders } from "../eventLogLoaders.ts";
import type { FoldProjectionDefinition, FoldProjectionOptions } from "../foldProjection.types.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";
import { MemoryFoldStore } from "./memoryFoldStore.fixture.ts";

const ADDED = "lw.test.added";
const addedSchema = testEventSchema(ADDED, z.object({ amount: z.number() }));
type Added = z.infer<typeof addedSchema>;
interface Sum {
  sum: number;
  lastEventOccurredAt: number;
}

const tenantId = createTenantId("project-1");
const context = { aggregateId: "run-1", tenantId };
const EVENTS = Array.from({ length: 12 }, (_, index): Added => ({
  id: `e${String(index).padStart(2, "0")}`,
  aggregateId: "run-1",
  aggregateType: "run",
  tenantId,
  type: ADDED,
  version: "2026-12-02",
  createdAt: index + 1,
  occurredAt: index + 1,
  data: { amount: index + 1 },
}));

/** A fold that takes ten milliseconds an event, and in which turns of the process it ran. */
async function slowFold(options: FoldProjectionOptions) {
  const log = EventStoreMemory.createForTesting<Added>();
  await log.storeEvents(EVENTS, { tenantId }, "run");
  let turn = 0;
  const foldedIn = new Set<number>();
  const store = new MemoryFoldStore<Sum>();
  const fold: FoldProjectionDefinition<Sum, Added> = {
    name: "sum",
    version: "2026-12-02",
    LastEventOccurredAtKey: "lastEventOccurredAt",
    eventTypes: [ADDED],
    init: () => ({ sum: 0, lastEventOccurredAt: 0 }),
    apply: (state, event) => {
      foldedIn.add(turn);
      const from = performance.now();
      while (performance.now() - from < 10);
      return { sum: state.sum + event.data.amount, lastEventOccurredAt: event.occurredAt };
    },
    store,
    options,
  };
  wireFoldEventLoaders({ fold, log: { aggregateType: "run", eventStore: log } });
  return {
    fold,
    foldedIn,
    stored: () => store.getWithApplied("run-1", context),
    /** Counts the turns other work of the process gets while `work` runs. */
    besideOthers: async (work: () => Promise<unknown>) => {
      const others = setInterval(() => turn++, 1);
      await work().finally(() => clearInterval(others));
    },
  };
}

describe("given an aggregate whose history takes long to fold", () => {
  const executor = new FoldProjectionExecutor();
  const last = EVENTS.at(-1)!;

  describe.each([
    ["in one read", {}],
    ["page by page", { refoldOnOutOfOrder: false }],
  ])("when the history comes %s", (_, options) => {
    /** @scenario "A long fold leaves the process to other work in between" */
    it.each([
      ["rebuilt for a missed event", {}],
      ["folded again after a store miss", { refoldOnStoreMiss: true }],
    ])("lets the process do other work while it is %s", async (kind, onMiss) => {
      const { fold, foldedIn, stored, besideOthers } = await slowFold({ ...options, ...onMiss });

      await besideOthers(() =>
        kind.startsWith("rebuilt")
          ? executor.rebuild(fold, last, context)
          : executor.execute(fold, last, context),
      );

      expect((await stored()).state?.sum).toBe(78);
      expect(foldedIn.size).toBeGreaterThan(1);
    });
  });
});
