/**
 * @vitest-environment node
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Event } from "../../domain/types.ts";
import {
  createMockFoldProjectionDefinition,
  createMockFoldProjectionStore,
  createTestEvent,
  createTestTenantId,
  TEST_CONSTANTS,
} from "../../services/__tests__/testHelpers.ts";
import { FoldProjectionExecutor } from "../foldProjectionExecutor.ts";

interface Seen {
  ids: string[];
  LastEventOccurredAt: number;
}

const { AGGREGATE_ID: aggregateId, AGGREGATE_TYPE, EVENT_TYPE_1 } = TEST_CONSTANTS;
const tenantId = createTestTenantId();
const context = { aggregateId, tenantId };
const at = (createdAt: number): Event =>
  createTestEvent(aggregateId, AGGREGATE_TYPE, tenantId, EVENT_TYPE_1, createdAt);

const [first, second] = [at(1_000), at(2_000)];

/** A fold over a log of two events, whose store holds `stored`. */
function seenFold(stored: Seen | null) {
  const store = createMockFoldProjectionStore<Seen>();
  vi.mocked(store.get).mockResolvedValue(
    stored ? { kind: "folded", state: stored } : { kind: "empty" },
  );
  const fold = createMockFoldProjectionDefinition("seen", {
    store,
    init: (): Seen => ({ ids: [], LastEventOccurredAt: 0 }),
    apply: (state: Seen, event: Event): Seen => ({
      ids: [...state.ids, event.id],
      LastEventOccurredAt: Math.max(state.LastEventOccurredAt, event.occurredAt),
    }),
    options: { refoldOnStoreMiss: true },
  });
  fold.eventLoader = async () => [first, second];
  fold.eventLoaderUpTo = async () => [first, second];
  return fold;
}

const upToSecond: Seen = { ids: [second.id], LastEventOccurredAt: second.occurredAt };

describe("counting rebuilds from an aggregate's history", () => {
  const executor = new FoldProjectionExecutor({ refoldHistoryRetryDelaysMs: [] });
  let meter = createRecordingMeterProvider();
  beforeEach(() => {
    meter = createRecordingMeterProvider();
    meter.install();
  });
  afterEach(() => meter.uninstall());

  /** @scenario "Every rebuild from an aggregate's history is counted by projection and reason" */
  it.each([
    {
      reason: "missed_handoff",
      fold: () => executor.rebuild(seenFold(upToSecond), first, context),
    },
    { reason: "store_miss", fold: () => executor.execute(seenFold(null), second, context) },
    { reason: "out_of_order", fold: () => executor.execute(seenFold(upToSecond), first, context) },
    {
      reason: "erasure",
      fold: () =>
        executor.refoldRemaining(seenFold(upToSecond), { ...context, erasureId: "erasure-1" }),
    },
  ])("counts one rebuild as $reason", async ({ reason, fold }) => {
    await fold();

    const seen = { projection_kind: "fold", projection_name: "seen" };
    expect(meter.valueOf("es_projection_rebuild_total", { ...seen, reason })).toBe(1);
    expect(meter.valueOf("es_projection_rebuild_total")).toBe(1);
  });

  /** @scenario "One rebuild for several missed events is counted once" */
  it("counts one rebuild for several missed events", async () => {
    await executor.rebuildBatch(seenFold(upToSecond), { missed: [first, second] }, context);

    expect(meter.valueOf("es_projection_rebuild_total")).toBe(1);
  });

  /** @scenario "A rebuild that never reaches the history is not counted" */
  it("counts nothing when the stored state cannot be read", async () => {
    const fold = seenFold(upToSecond);
    vi.mocked(fold.store.get).mockRejectedValue(
      Object.assign(new Error("store down"), { code: "store_down" }),
    );

    await expect(executor.rebuild(fold, first, context)).rejects.toMatchObject({
      code: "store_down",
    });

    expect(meter.valueOf("es_projection_rebuild_total")).toBe(0);
  });

  it("counts nothing for an event folded on top of its state", async () => {
    await executor.execute(seenFold(upToSecond), at(3_000), context);

    expect(meter.valueOf("es_projection_rebuild_total")).toBe(0);
  });
});
