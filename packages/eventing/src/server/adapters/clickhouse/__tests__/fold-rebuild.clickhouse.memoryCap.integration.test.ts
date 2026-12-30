/** @vitest-environment node */

/**
 * A fold rebuilt from a long history in a real ClickHouse event log, through the executor and the
 * ClickHouse event store, with every read capped: it reads in pages, and a retry ends the same.
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTenantId } from "../../../../domain/tenantId.ts";
import type { Event } from "../../../../domain/types.ts";
import { UndeletableMemoryFoldStore } from "../../../../projections/__tests__/memoryFoldStore.fixture.ts";
import { wireFoldEventLoaders } from "../../../../projections/eventLogLoaders.ts";
import type { FoldProjectionDefinition } from "../../../../projections/foldProjection.types.ts";
import { FoldProjectionExecutor } from "../../../../projections/foldProjectionExecutor.ts";
import { recordToEvent } from "../../../../stores/eventStoreUtils.ts";
import { createEventingRetentionConfiguration } from "../../../eventing-server-runtime.ts";
import { EventingClickHouseEventStore } from "../event-store.clickhouse.ts";
import {
  AGGREGATE_TYPE,
  EVENT_TYPE,
  type EventLogHistory,
  MIB,
  PAGE,
  startEventLogHistory,
} from "./event-log-history.fixture.ts";

const tenantId = `${randomUUID()}-fold-rebuild`;
const EVENTS = 50_000;
/** Each read's memory cap: well under what the whole history's payloads take. */
const CAP_BYTES = 64 * MIB;

let history: EventLogHistory;

interface Counted {
  count: number;
  LastEventOccurredAt: number;
}

/** An order-insensitive counting fold, its history read through the ClickHouse event store. */
function countingFoldOverEventLog({ tags }: { tags: string[] }) {
  const store = new UndeletableMemoryFoldStore<Counted>();
  const fold: FoldProjectionDefinition<Counted, Event> = {
    name: "eventCount",
    version: "2026-12-16",
    eventTypes: [EVENT_TYPE],
    LastEventOccurredAtKey: "LastEventOccurredAt",
    init: () => ({ count: 0, LastEventOccurredAt: 0 }),
    apply: (state, event) => ({
      count: state.count + 1,
      LastEventOccurredAt: Math.max(state.LastEventOccurredAt, event.occurredAt),
    }),
    store,
    options: { refoldOnOutOfOrder: false },
  };
  wireFoldEventLoaders({
    fold,
    log: {
      aggregateType: AGGREGATE_TYPE,
      eventStore: EventingClickHouseEventStore.create({
        repository: history.repositoryTagging({ settings: { max_memory_usage: CAP_BYTES }, tags }),
        retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
      }),
    },
  });
  return { fold, store };
}

beforeAll(async () => {
  history = await startEventLogHistory({ suite: "eventing-fold-rebuild-memory-cap", tenantId });
}, 180_000);

afterAll(async () => {
  await history?.stop();
});

describe("a fold rebuild over the ClickHouse event log", () => {
  describe("when a long aggregate is rebuilt for a missed hand-off under a per-query memory cap", () => {
    const aggregateId = `${tenantId}-rebuilt`;

    beforeAll(async () => {
      await history.storeHistory({ aggregateId, events: EVENTS });
    }, 180_000);

    /** @scenario "A long aggregate rebuilds under a per-query memory cap, and a retry ends the same" */
    it("folds every event once, and a second run stores the same state and applied set", async () => {
      const reads: string[] = [];
      const { fold, store } = countingFoldOverEventLog({ tags: reads });
      const missed = recordToEvent<Event>(
        history.recordOf({ aggregateId, index: EVENTS - 1 }),
        aggregateId,
      );
      const context = { tenantId: createTenantId(tenantId), aggregateId };
      const executor = new FoldProjectionExecutor();

      const first = await executor.rebuild(fold, missed, context);
      const second = await executor.rebuild(fold, missed, context);

      expect(first.count).toBe(EVENTS);
      expect(second).toEqual(first);
      const rows = store.versionsOf(context);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toEqual(rows[0]);
      // Read a page at a time, not in one read the cap happens to allow.
      expect(reads.length).toBeGreaterThanOrEqual((2 * EVENTS) / PAGE);
    }, 180_000);
  });
});
